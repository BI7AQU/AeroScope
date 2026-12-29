import net from 'node:net';
import readline from 'node:readline';
import { EventEmitter } from 'node:events';
import { parseBaseStationLine } from './parser.js';

const RATE_WINDOW_SECONDS = 5;

/**
 * Persistent TCP client for an SBS-1/BaseStation feed (rtl1090 port 30003).
 * Emits "message" with parsed messages and "status" whenever the link state changes.
 * Reconnects forever with a short capped backoff.
 */
export class BaseStationFeed extends EventEmitter {
  constructor({
    host = '127.0.0.1',
    port = 30003,
    reconnectMinMs = 1000,
    reconnectMaxMs = 5000,
    connectTimeoutMs = 6000,
  } = {}) {
    super();
    this.host = host;
    this.port = port;
    this.reconnectMinMs = reconnectMinMs;
    this.reconnectMaxMs = reconnectMaxMs;
    this.connectTimeoutMs = connectTimeoutMs;

    this.state = 'connecting';
    this.attempts = 0;
    this.connectedAt = null;
    this.lastMessageAt = null;
    this.lastError = null;
    this.linesReceived = 0;
    this.parsedMessages = 0;
    this.ignoredLines = 0;
    this.bytesReceived = 0;

    this._socket = null;
    this._reconnectTimer = null;
    this._stopped = false;
    this._rateBuckets = new Map();
  }

  start() {
    if (!this._stopped && (this._socket || this._reconnectTimer)) return;
    this._stopped = false;
    this._connect();
  }

  stop() {
    this._stopped = true;
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    if (this._socket) {
      const socket = this._socket;
      this._socket = null;
      socket.removeAllListeners();
      socket.on('error', () => {});
      socket.destroy();
    }
    this.state = 'disconnected';
  }

  _connect() {
    if (this._stopped) return;

    this.state = 'connecting';
    const socket = net.createConnection({ host: this.host, port: this.port });
    this._socket = socket;

    let lineReader = null;
    let connected = false;

    socket.setTimeout(this.connectTimeoutMs);
    socket.setNoDelay(true);

    socket.once('connect', () => {
      if (this._socket !== socket) return;
      connected = true;
      socket.setTimeout(0);
      socket.setKeepAlive(true, 10000);
      this.attempts = 0;
      this.connectedAt = Date.now();
      this.lastError = null;
      this.state = 'connected';

      lineReader = readline.createInterface({ input: socket, crlfDelay: Infinity });
      lineReader.on('line', (line) => this._handleLine(line));
      this.emit('status');
    });

    socket.on('data', (chunk) => {
      this.bytesReceived += chunk.length;
    });

    socket.on('timeout', () => {
      if (this._socket !== socket) return;
      if (!connected) {
        const error = new Error(`connect timeout after ${this.connectTimeoutMs} ms`);
        error.code = 'ETIMEDOUT';
        socket.destroy(error);
      }
    });

    socket.on('error', (error) => {
      if (this._socket !== socket) return;
      this.lastError = error.code ? `${error.code}: ${error.message}` : error.message;
    });

    socket.on('close', () => {
      if (this._socket !== socket) return;
      this._socket = null;
      if (lineReader) {
        lineReader.close();
        lineReader = null;
      }
      if (this._stopped) {
        this.state = 'disconnected';
        this.emit('status');
        return;
      }

      this.attempts += 1;
      const delay = Math.min(
        this.reconnectMaxMs,
        this.reconnectMinMs * 2 ** Math.min(this.attempts - 1, 3),
      );
      this.state = 'connecting';
      this.emit('status');
      this._reconnectTimer = setTimeout(() => {
        this._reconnectTimer = null;
        this._connect();
      }, delay);
      if (typeof this._reconnectTimer.unref === 'function') this._reconnectTimer.unref();
    });
  }

  _handleLine(rawLine) {
    const line = rawLine.trim();
    if (!line) return; // rtl1090 / dump1090 send blank heartbeat lines

    this.linesReceived += 1;
    const message = parseBaseStationLine(line);
    if (!message) {
      this.ignoredLines += 1;
      return;
    }

    const now = Date.now();
    this.parsedMessages += 1;
    this.lastMessageAt = now;
    this._recordRate(now);
    this.emit('message', message);
  }

  _recordRate(now) {
    const second = Math.floor(now / 1000);
    this._rateBuckets.set(second, (this._rateBuckets.get(second) || 0) + 1);
    for (const key of this._rateBuckets.keys()) {
      if (key <= second - RATE_WINDOW_SECONDS - 1) this._rateBuckets.delete(key);
    }
  }

  /** Average parsed messages per second over the last completed 5 seconds. */
  getRate(now = Date.now()) {
    const second = Math.floor(now / 1000);
    let sum = 0;
    for (let s = second - RATE_WINDOW_SECONDS; s < second; s += 1) {
      sum += this._rateBuckets.get(s) || 0;
    }
    return Math.round((sum / RATE_WINDOW_SECONDS) * 10) / 10;
  }

  getStatus(now = Date.now()) {
    return {
      state: this.state,
      host: this.host,
      port: this.port,
      connectedAt: this.connectedAt,
      lastMessageAt: this.lastMessageAt,
      lastError: this.lastError,
      attempts: this.attempts,
      bytesReceived: this.bytesReceived,
      linesReceived: this.linesReceived,
      parsedMessages: this.parsedMessages,
      ignoredLines: this.ignoredLines,
      messagesPerSecond: this.getRate(now),
    };
  }
}
