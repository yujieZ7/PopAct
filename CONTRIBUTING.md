# 为 PopAct 贡献代码和素材

在 Issue 或合并请求中说明改动解决的问题、影响的平台和验证结果。示例使用自己创建的数据、虚构账号及 `example.invalid` 地址。提交前检查截图、日志、示例场景和压缩包中的内部地址、密钥、签名链接和个人信息。涉及安全问题时请按[安全报告说明](SECURITY.md)私下联系维护者。

## 代码、依赖和素材的授权

- 提交原创代码前，确认自己有权按项目的 [MIT 许可证](LICENSE)授权。引入第三方代码时，保留原有版权声明、许可证和修改说明。
- 对直接复制的代码、字体、图标、模型、数据集及预编译工具，在 [NOTICE](NOTICE) 中记录来源、版本或修订号、实际采用的许可证及随包声明的位置。商标、人物形象、模型和二进制组件需分别确认公开展示和再分发的权限。
- 更新 npm 依赖后，同步锁文件并运行 `node scripts/notice-inventory.cjs`。涉及原生库或构建产物时，同时更新对应源码、补丁、许可原文和构建说明。
- 提交前运行改动涉及的命令行测试。在合并请求中写明实际执行的命令和平台。完整开发与构建步骤见 [中文 README 的「从源码运行」](README.zh-CN.md#从源码运行)。

## 维护内置 Skill

客户端按[内置技能清单](src/shared/bundled-skills.json)打包本仓 `src/skills/<技能名>` 下的文件。更新建场或运镜技能时，将上游的本地脚本、模板和说明合入对应的 `blender/` 目录，保留 Studio 入口和已有技能名。云端图生通过 Studio 的 API 配置调用。同步后检查文档相对路径和打包结果，再验证客户端发现流程。

```sh
npm run build:node && node --test test/skills.test.cjs test/mcp.test.cjs
```

## 准备公开版本

常规 `npm run package` 或平台打包命令生成「自行构建」安装包。安装包文件名和客户端「版本信息」显示带构建时间的完整版本号，例如 `1.0.1-local.20261222.1517`。自行构建的安装包禁用自动更新。

官方发布流程须设置 `STUDIO_UPDATE_BASE_URL` 为公开版更新目录的 HTTPS 地址，并在打包命令后传入 `-- --official`，例如 `npm run package:mac:arm64 -- --official`。此模式写入官方发行标识，并为对应平台生成更新清单。

确定对外发布的提交、分支和标签，复核这些引用可访问的历史，特别是已删除的研发文档、测试地址及素材。仅交付源码快照时，从审定版本导出，排除本地缓存、内部构建和工作区临时文件。

### 校验安装包和源码附件

在仓库根目录执行以下命令。将 `release_version` 设为本次打包输出的完整版本号。`dist/release` 中应有三个平台的安装包，对应的源码 ZIP 位于 `updates/<完整版本号>/`。

```sh
release_version='1.0.1-20261222.1517' # 替换为本次构建版本号
npm run verify:release -- "dist/release/updates/$release_version" --output dist/release --source src
```

单独核对某个平台可追加 `--target mac-arm64`、`--target mac-x64` 或 `--target win-x64`。校验程序会解包安装程序并核对公开发行内容、第三方声明、构建记录和源码附件。完整三平台校验需要能够挂载 DMG 的 macOS 环境。

复核 [示例素材来源](NOTICE) 及上述校验结果，再交付同一构建的安装包和源码 ZIP。发布后按安装包内 `third-party/SOURCE-ACCESS.txt` 的说明检查附件能否下载，并核对 SHA-256。
