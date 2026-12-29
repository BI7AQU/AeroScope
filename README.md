# AeroScope · ADS-B 实时空域雷达

连接本机 rtl1090（SBS/BaseStation 格式，默认 `127.0.0.1:30003`），实时解析 ADS-B 报文，在网页地图上显示空中交通。Node.js 后端 + Vue 3 前端，一条命令启动，只使用真实数据流。

![AeroScope](https://img.shields.io/badge/version-1.0.0-blue)

## 功能

- **实时地图**：Leaflet 地图实时渲染航空器位置、航向、高度配色、航迹线（选中目标双层实线）
- **多种底图**：腾讯地图（原生深/浅双风格）、高德地图、OSM、ESRI 卫星影像；GCJ-02 / WGS-84 自动坐标转换
- **深浅色切换**：地图左上角太阳/月亮按钮一键切换底图深浅模式
- **档案富化**：接入 [adsbdb.com](https://www.adsbdb.com) 自动匹配注册号、机型、运营人、飞机照片与航线起降机场
- **机场图层**：附近机场 + 跑道几何 + 跑道号标签（按缩放分级显示）
- **航司 Logo**：列表实时显示航司标识
- **IATA / ICAO 统一切换**：一个开关同时控制呼号（如 `MU2081` ↔ `CES2081`）与机场三/四字码显示
- **观测站选点**：在地图上点选接收机位置，测距环与距离/方位随动
- **航司 logo 本地内置**：36 家中国航司 logo（SVG/PNG）随程序打包，零联网获取
- **目标超时可调**：30 秒 – 2 小时，持久化保存

## 快速开始

### 环境要求

- Node.js ≥ 20.19
- rtl1090 或其他输出 SBS/BaseStation 格式的 ADS-B 解码器（监听 30003 端口）

### 启动

```bash
npm install
npm run build
npm start
```

或使用一键启动脚本（交互式输入数据源地址/端口、Web 端口，回车取默认值）：

```bat
:: Windows
start.bat
```

```bash
# Linux / macOS
./start.sh
```

启动后打开 `http://127.0.0.1:8090`。

## 配置

### 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `RTL1090_HOST` | `127.0.0.1` | ADS-B 数据源地址 |
| `RTL1090_PORT` | `30003` | ADS-B 数据源端口（SBS/BaseStation TCP） |
| `PORT` | `8090` | Web 服务端口 |
| `HOST` | `127.0.0.1` | Web 服务绑定地址 |

### Web 设置面板

- 底图选择、深浅切换、标签/航迹/测距环/机场图层开关
- IATA/ICAO 代码格式、目标超时（秒）
- 接收机坐标（可手动填写或在地图上选点）
- 以上设置保存在浏览器本地，目标超时同步持久化到服务端

## 开发

```bash
npm run dev:server   # 后端（node --watch）
npm run dev:web      # 前端（vite，代理 /api 与 /ws 到 127.0.0.1:8080，可用 AERO_API_TARGET 覆盖）
npm test             # 27 项单元测试
npm run probe        # 只监听并打印数据源报文，验证链路
npm run build        # 生产构建到 dist/
```

## 目录结构

```
server/          Node.js 后端（Express + ws）
  adsb/            SBS 报文解析、目标跟踪、TCP 数据源
  services/        档案/航线/照片富化与磁盘缓存、机场数据
  data/            运行时缓存（aircraft/routes/photos，gitignore）
src/             Vue 3 前端（Vite + Leaflet）
shared/          前后端共用的大地计算工具
scripts/         机场数据集构建、数据源探测脚本
tests/           单元测试
```

## 数据来源与致谢

- 航空器档案与航线：[adsbdb.com](https://www.adsbdb.com) 公共 API
- 航司 Logo（内置）：主要航司 SVG 来自 [soaring-symbols](https://github.com/soaring-symbols/soaring-symbols)（MIT），其余来自 [Kiwi.com](https://images.kiwi.com) 与 [Jxck-S/airline-logos](https://github.com/Jxck-S/airline-logos) 公开资源
- 机场与跑道数据：[OurAirports](https://ourairports.com/data.html)（构建脚本内置）
- 地图瓦片：腾讯地图、高德地图、OpenStreetMap、Esri

## 许可

本项目基于 [GPL-3.0](LICENSE) 授权发布。使用外部数据源请遵守其服务条款。
