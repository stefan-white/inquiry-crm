# 许可证

Copyright (c) 2026 DUOYUAN

本项目采用 [MIT 许可证](LICENSE)。允许使用、修改、分发和商业使用。分发本软件或其重要部分时，请保留版权声明和许可声明。完整条款见 LICENSE。

## 第三方组件

地图轮廓基于 Natural Earth 公有领域地图数据。第三方依赖各自遵循上游许可。

第三方组件清单在 `THIRD_PARTY_LICENSES.md`。清单由锁文件生成，包含开发依赖与各平台可选依赖，不代表它们全部在运行时加载。`npm run licenses:check` 检查清单与锁文件是否一致并拒绝缺失许可证标识。

需要保留并复核的上游许可包括 MariaDB 驱动的 LGPL、sharp/libvips 的 LGPL、lightningcss 与 axe-core 的 MPL、elkjs 的 EPL 及 caniuse-lite 数据的 CC-BY。具体版本、复合许可表达式和位置均列在清单中。

本仓库只含项目源码及锁文件，不包含第三方依赖目录或编译二进制。今后分发容器、安装包、修改过的依赖或包含依赖的构建产物时，需针对实际产物保留上游许可文本和 notices，核实适用的源码提供及署名要求。元数据清单不能代替这些工作。
