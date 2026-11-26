
# Agent Harness Lab 架构设计

## 1. 项目目标

构建一个基于 MCP 的个人知识库管理 Agent。

## 2. 核心组件

### MCP Host
负责协调多个 MCP Client，管理业务流程。

### Search Server
负责在知识库目录中搜索指定文档。

### Resource Server
负责根据 Resource URI 读取指定文档的实际内容。

### Prompt Server
负责生成文档总结任务所需要的 Prompt。

## 3. 数据流

1. 用户指定需要查询的文档。
2. Host 调用 Search Tool 搜索文档。
3. Host 根据文档 ID 调用 Resource 读取文档。
4. Host 将真实文档内容传递给 Prompt。
5. Prompt Server 返回总结任务的消息。

## 4. 后续计划

- 增加 PostgreSQL 文档索引。
- 增加 Redis 缓存。
- 接入大语言模型。
