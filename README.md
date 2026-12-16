# Inquiry CRM · 询盘与销售跟进

[MIT License](LICENSE) · [贡献指南](CONTRIBUTING.md) · [安全反馈](SECURITY.md)

Self-hosted CRM for reviewing inquiries, assigning sales ownership and tracking follow-ups. Chinese interface. Built with Next.js, TypeScript, Prisma and MySQL.

运营人员可以从询盘回到邮件原件，确认客户归属后把采购事项交给业务员。业务员可以在自己的工作台接手、记录首次联系、安排下一次跟进。一个客户的两项采购可以分别追踪，避免重复转发或历史邮件把进度混在一起。

![使用虚构客户的桌面跟进看板](docs/images/followups.png)

## 使用场景

| 角色 | 可以完成的工作 |
| --- | --- |
| 运营 | 复核邮件、网站表单和平台通知，排查重复及漏转询盘，审核归属与交接 |
| 销售 | 接手采购事项，查看授权范围内的原件，登记联系、承诺、交付和下次跟进 |
| 负责人 | 按日历、国家和团队查看询盘、客户与成交记录，核对交接及逾期情况 |
| 管理员 | 管理用户、团队、权限和邮箱绑定 |

截图来自隔离测试库。新安装的数据库没有演示客户、真实邮件、可用密钥或默认密码。

## 本地启动

需要 Node.js 24、npm 和本机 MySQL。测试使用 MySQL 9.6.0。请先创建空库和仅能操作该库的数据库用户。以下命令适用于 macOS 或 Linux。

```sh
git clone https://github.com/stefan-white/inquiry-crm.git
cd inquiry-crm
npm ci --ignore-scripts
npm run setup
```

打开新建的 `.env`，设置 `DATABASE_URL`，例如 `mysql://USER:PASSWORD@127.0.0.1:3306/inquiry_crm`。账号和密码中的特殊字符需进行 URL 编码。初始化脚本会生成独立的会话密钥、邮件加密密钥及管理员密码，并拒绝覆盖已有文件。请妥善保管这些值。

```sh
npx prisma generate
npx prisma migrate deploy
npm run bootstrap:admin
npm run dev
```

1. 打开 [管理员入口](http://127.0.0.1:3000/console/login)，用 `.env` 中的 `ADMIN_USERNAME` 和 `ADMIN_PASSWORD` 登录。初始化仅允许在本地空用户表执行一次。
2. 在用户管理中创建团队和业务账号。通过 [业务入口](http://127.0.0.1:3000/login) 登录，先用虚构联系人走一遍新建客户、跟进和预约。
3. 接入自己的邮箱前，先按 [.env.example](.env.example) 设置公共邮箱、在岗及历史销售邮箱、公司域名与别名。示例使用无效域名，须替换。不要公开开发服务器。

## 可选集成

- **邮件采集**需要独立启动 `npm run operations:worker`。仅运行一个采集器，先配置 IMAP 访问范围、账号与采集计划。联网时段默认全天开放。如需限制采集，在各服务环境中统一设置 `CRM_NETWORK_WINDOW`，例如 `07:00-23:00`。使用北京时间，起点包含、终点不包含，不支持跨日。早报在北京时间 09:00 切分，09:05 起检查。
- **网站表单**使用 [接收端](src/lib/website-lead-ingest.ts) 和 [导入脚本](scripts/sync-website.py)。站点白名单、旧版表单标题和转发格式是工业设备场景的示例，需要按自己的来源调整。WhatsApp 支持人工复核资料的导入和跟进。
- **企业微信**需要 HTTPS 域名、企业与应用 ID、密钥文件及 [成员映射](examples/wecom-members.example.json)。单独的 [网关](scripts/wecom-public-gateway.ts) 支持业务账号密码和扫码登录，管理后台应限制在可信网络内。
- **AI 辅助**包括邮件翻译、审核和分配建议。初始配置无凭据。启用前请核对 [模型配置](src/lib/ai-model.ts)、费用、数据处理范围及权限。待分配审核需启用 `CRM_INQUIRY_AI` 并设置有相应权限的 `CRM_MORNING_USER_ID`。建议需要人工复核。

## 验证与部署

在独立的干净检出目录运行以下命令。需安装 Docker、Bash 和 Google Chrome。测试脚本拒绝载入业务环境文件，创建仅绑定回环地址的临时 MySQL 容器，校验服务器身份，退出时移除容器与测试卷。邮件和模型均使用模拟服务。

```sh
npm ci --ignore-scripts
npm run check:public
npm run licenses:check
npm run lint
DATABASE_URL=mysql://build:unused@127.0.0.1:9/build_only npm run build
npm run test:isolated
```

部署时在单独目录配置自己的环境，通过 `npm run build` 和 `npm run start:prod` 启动。服务默认监听 127.0.0.1:3000。自行配置 HTTPS、访问限制和备份，升级前请验证数据库与私有归档可以同时恢复。维护脚本的写入审批与首次初始化分开，详见 [运维说明](docs/OPERATIONS.md)。

## 许可证

Copyright (c) 2026 DUOYUAN · [MIT](LICENSE) · [第三方许可说明](LICENSING.md) · [依赖清单](THIRD_PARTY_LICENSES.md)


### 版本与迁移

0.1.1 使用新的安装基线。全新安装请使用空数据库，部门负责人需由管理员明确指定。系统不会根据登录名或注册顺序授予管理权限。

从 0.1.0 迁移时先备份数据库和配置，在隔离副本上核对迁移记录及现有管理权限。组织权限迁移的初始化逻辑已调整，已经执行过该迁移的实例请保留原迁移文件及校验记录。不要重跑初始化、重置现有数据库或直接覆盖迁移历史。升级不会自动撤回已有授权。请重新核对采集时段和早报计划。

### 提交前隐私检查

暂存改动后运行 `npm run check:public`。它读取 Git 暂存区，检查配置、邮箱域名、凭据格式、二进制文件和迁移中的登录名映射。报错编号对应 `git ls-files --stage` 的行号。测试请使用保留域名和合成内容。识别平台通知时允许部分公共服务域名。请人工核对示例文本和截图，自动检查无法识别所有个人信息。不要把内部对照表、真实邮件或扫描日志加入仓库。

WhatsApp 跟进示例使用 `review-v1` 批次标记。已有自定义导入数据需先在备份副本中确认字段结构，再映射到该标记。
