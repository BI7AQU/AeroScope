/**
 * Common Chinese airline designators keyed by ICAO callsign prefix (first three
 * letters of an airline callsign). Used to enrich the UI with a Chinese name
 * and the IATA code needed for airline logos; unknown prefixes fall back to the
 * generated global ICAO->IATA map.
 */
import { ICAO_TO_IATA } from './airlineIcaoIata.js';

const AIRLINES = Object.freeze({
  CES: { name: '中国东方航空', iata: 'MU' },
  CCA: { name: '中国国际航空', iata: 'CA' },
  CSN: { name: '中国南方航空', iata: 'CZ' },
  CSZ: { name: '深圳航空', iata: 'ZH' },
  CHH: { name: '海南航空', iata: 'HU' },
  CSH: { name: '上海航空', iata: 'FM' },
  DKH: { name: '吉祥航空', iata: 'HO' },
  CQH: { name: '春秋航空', iata: '9C' },
  CXA: { name: '厦门航空', iata: 'MF' },
  CHB: { name: '西部航空', iata: 'PN' },
  CDC: { name: '长龙航空', iata: 'GJ' },
  HXA: { name: '华夏航空', iata: 'G5' },
  UEA: { name: '成都航空', iata: 'EU' },
  OKA: { name: '奥凯航空', iata: 'BK' },
  GCR: { name: '天津航空', iata: 'GS' },
  JYH: { name: '九元航空', iata: 'AQ' },
  CGH: { name: '桂林航空', iata: 'GT' },
  CBJ: { name: '首都航空', iata: 'JD' },
  CDG: { name: '山东航空', iata: 'SC' },
  CSC: { name: '四川航空', iata: '3U' },
  CUA: { name: '中国联合航空', iata: 'KN' },
  FZA: { name: '福州航空', iata: 'FU' },
  GXA: { name: '北部湾航空', iata: 'GX' },
  KNA: { name: '昆明航空', iata: 'KY' },
  LKE: { name: '祥鹏航空', iata: '8L' },
  QDA: { name: '青岛航空', iata: 'QW' },
  TBA: { name: '西藏航空', iata: 'TV' },
  HBH: { name: '河北航空', iata: 'NS' },
  YZR: { name: '金鹏航空', iata: 'Y8' },
  CSS: { name: '顺丰航空', iata: 'O3' },
  CKK: { name: '中国货运航空', iata: 'CK' },
  CYZ: { name: '中国邮政航空', iata: 'CF' },
  CUH: { name: '乌鲁木齐航空', iata: 'UQ' },
  CJG: { name: '江西航空', iata: 'RY' },
  EPA: { name: '东海航空', iata: 'DZ' },
  RLH: { name: '瑞丽航空', iata: 'DR' },
});

function airlineCodeForCallsign(callsign) {
  if (!callsign || typeof callsign !== 'string') return null;
  const match = /^([A-Z]{3})[0-9][A-Z0-9]*$/.exec(callsign);
  return match ? match[1] : null;
}

export function airlineForCallsign(callsign) {
  const code = airlineCodeForCallsign(callsign);
  return code ? AIRLINES[code]?.name || null : null;
}

export function airlineMetaForCallsign(callsign) {
  const code = airlineCodeForCallsign(callsign);
  return code ? AIRLINES[code] || null : null;
}

/**
 * Resolve the IATA designator used for logo lookup on a tracked aircraft.
 * Order: adsbdb route info -> known Chinese table (by callsign prefix) ->
 * adsbdb operator ICAO -> route airline ICAO -> callsign prefix via the
 * generated global ICAO->IATA map (238 airlines).
 */
export function resolveAirlineIata(ac) {
  if (!ac) return null;
  if (ac.airlineIata) return ac.airlineIata;
  const prefix = airlineCodeForCallsign(ac.callsign);
  const fromTable = prefix && AIRLINES[prefix]?.iata;
  if (fromTable) return fromTable;
  if (ac.operatorIcao && ICAO_TO_IATA[ac.operatorIcao]) return ICAO_TO_IATA[ac.operatorIcao];
  if (ac.airlineIcao && ICAO_TO_IATA[ac.airlineIcao]) return ICAO_TO_IATA[ac.airlineIcao];
  return (prefix && ICAO_TO_IATA[prefix]) || null;
}

/**
 * Format a callsign / flight number for display under the global IATA/ICAO
 * code-mode switch. In IATA mode the ICAO airline prefix is converted to its
 * IATA designator when known (CES2081 -> MU2081, UAL123 -> UA123); unknown
 * prefixes and ICAO mode return the callsign unchanged.
 */
export function formatCallsign(callsign, mode) {
  if (!callsign || typeof callsign !== 'string') return callsign || null;
  if (mode !== 'iata') return callsign;
  const code = airlineCodeForCallsign(callsign);
  if (!code) return callsign;
  const iata = AIRLINES[code]?.iata || ICAO_TO_IATA[code];
  return iata ? iata + callsign.slice(3) : callsign;
}
