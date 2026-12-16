# 参与贡献

欢迎提交问题和拉取请求。提交代码前请确认你有权按本项目的 [MIT 许可证](LICENSE) 提供这些改动。

请先用虚构数据复现问题，再提交小范围修改。说明触发条件、预期行为、实际行为、验证结果和已知限制。功能建议请描述用户要完成的任务。

1. 使用 `.node-version` 指定的 Node.js 24 和 `npm ci --ignore-scripts`。Prisma 客户端在 prebuild/predev 阶段生成。
2. 在独立数据库中验证，禁止使用正式客户资料或真实邮箱账号。
3. 执行 `npm run lint`、`npm run build` 和 `npm run test:isolated`。本地需安装 Docker 和 Google Chrome。CI 会安装独立浏览器。
4. 修改权限、客户归属、邮件身份或交接逻辑时，保留历史回归并增加有意义的反例。
5. 界面改动检查桌面及手机布局，并核对管理员与业务用户权限。

不要提交 `.env`、令牌、Cookie、HAR、数据库导出、真实邮件、附件、客户截图、组织成员绑定或私有操作日志。测试联系人使用保留的示例域名。

AI 辅助生成的代码同样需要人工审查和回归验证。不要让贡献脚本自动发信、调用收费服务或写入业务数据库。

依赖更新需一并提交 package.json 与 package-lock.json，运行 `npm audit --audit-level=low --ignore-scripts --package-lock-only`、`npm run licenses:generate`、`npm run licenses:check`，复核锁文件变化范围后完成同样回归。不要自动升级 Prisma 主版本、删除安全 override 或执行 `npm audit fix --force`。

`.github/workflows/ci.yml` 使用 Node 24、临时 MySQL 和合成邮件运行上述检查。工作流权限仅为读取源码，不使用仓库 secrets，也不部署或发布。测试容器使用每次随机生成的密码。公开仓库的主分支推送和 PR 自动触发验证，私有仓库只运行手动触发的验证。

提交小范围 PR，按模板填写问题、变更行为和验证证据。依赖机器人也不能跳过审核。涉及客户归属、首次联系、交接或邮箱权限时，必须分别核对管理员、业务用户和无权限访问者。
