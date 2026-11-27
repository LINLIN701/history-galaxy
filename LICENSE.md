# 许可

本项目采用**双许可**，代码与数据分开授权。

## 代码

**GNU Affero General Public License v3.0 (AGPL-3.0)**

你可以自由使用、修改、分发，但如果把它作为网络服务提供给别人使用，必须同样以 AGPL-3.0 开放你的修改。

## 数据

**Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0)**

你可以自由复制、分发、修改、商用，条件是：

1. **署名**：标注「历史银河 / History Galaxy」及原始条目链接
2. **相同方式共享**：衍生数据必须以 CC BY-SA 4.0 授权

## 三条不变条款

以下条款是项目的章程性承诺，任何版本、任何维护者都不得修改：

1. 核心时间轴与社区共创内容**永久免费开放**，不设订阅、不设付费墙。
2. 数据 CC BY-SA 4.0，代码 AGPL-3.0。
3. 争议条目**并列多源，不做单一裁判**。

## 第三方数据

引用第三方数据时，其原始许可优先于本许可。**CC BY-NC 与 ODbL 来源的数据不得用于任何商业化出口**（见 `docs/decisions/ADR-001~004.md` ADR-003）。

每条数据的 `claims[].license` 字段记录其真实来源许可。

## 数据托管冗余

为保证项目即使停止维护数据仍然可用，定期将数据快照推送至 Zenodo（带 DOI）与 archive.org。
