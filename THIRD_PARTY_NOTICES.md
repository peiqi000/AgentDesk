# 第三方声明

## dsh-cost-meter 价表与计价口径

指挥全景「用量与费用」的插件内嵌价表（`lib/board/panorama/embedded-price-snapshot.js`）与
峰谷/历史计价口径（`lib/board/panorama/embedded-pricing.js`）参考并内嵌自
**dsh-cost-meter 1.9.134** 的公开价表、峰谷规则与计价行为。价表快照由开发期只读提取后
固化为插件内源码；运行时不读取 dsh-cost-meter 目录、配置文件、账本或服务，也不导入其模块。

项目来源：`dsh-cost-meter` 1.9.134（MIT License）。

冷会话快速扫描（`lib/board/panorama/usage-scan.js`）中 zstd 帧边界扫描、分块解压、
单文件解压/单行/帧大小上限与事件循环让出的思路改写自同一项目 1.9.134 的
`lib/backfill.js`（MIT License，版权与许可同上）。运行时不读取或导入 dsh-cost-meter
任何文件/模块，仅在插件内保留独立实现。

```text
MIT License

Copyright (c) 2026 dsh-cost-meter contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
