# Cost & Tag

一个只记「花费」的离线记账应用。一条流水 = **金额 + 时间 + 一串词**。

<p align="center">
  <img src="docs/screenshots/home.png" width="240" alt="首页" />
  <img src="docs/screenshots/timeline.png" width="240" alt="流水" />
  <img src="docs/screenshots/tags.png" width="240" alt="标签" />
</p>

---

## 设计取向

记账软件的复杂度几乎全部来自「分类体系」—— 账户、父子标签、等价关系、归属期、备注……
每一项单独看都合理，叠在一起就没人愿意每天记账了。

这个应用的出发点是：**所有概念都应该是标签，而标签就是简短的自然语言。**

| 常见概念 | 这里的处理 |
|---|---|
| 账户（现金 / 银行卡 / 花呗） | 一个词 |
| 标签父子关系 | 无 |
| 标签等价关系 | 无 |
| 归属期 | 一个词 |
| 备注 | 拆成几个词 |
| 收入 / 转账分类 | 收入单独成表 |

代价是明确的：无法回答「我现在欠花呗多少」，只能回答「我在花呗上花了多少」。
换来的是记一笔只需要打一行字。

---

## 数据模型

5 张表：

| 表 | 作用 |
|---|---|
| `meta` | 键值对（账本身份等） |
| `tag` | 词 |
| `ledger_entry` | 花费。只允许 `expense`，金额必须为负 |
| `income_entry` | 收入。可正可负 |
| `entry_tag` | 流水 ↔ 词的事实链接 |

### 核心不变量

1. `ledger_entry.amount_minor < 0` —— 花费必须是负数
2. `entry_tag.raw_text` **永不回写** —— 改标签名不影响历史流水的显示
3. 活跃链接不能指向已删除的标签
4. 所有删除都是软删（打 `deleted_at_ms` 标记）

### 余额

```
余额 = sum(income_entry) − sum(ledger_entry 的绝对值)
```

不存余额字段。存下来就会和明细打架（「删掉一笔花费时该不该回滚余额」无解），
算出来就没这个问题。

---

## 技术栈

| 层 | 选型 |
|---|---|
| 前端 | React + TypeScript + Vite |
| 原生壳 | Capacitor（Android） |
| 数据库 | SQLite |
| 测试 | node:test + vitest |

数据库层抽象成一个 `SqlDriver` 接口，三个实现：

- `node:sqlite` —— 测试与桌面
- `sql.js`（WASM）+ IndexedDB —— 浏览器
- Capacitor 原生插件 —— 真机

三者跑同一套契约测试，所以领域层和界面层对平台无感知。

---

## 目录结构

```
app/
├── db/migrations/     SQL 迁移（schema 版本真相 = PRAGMA user_version）
├── src/
│   ├── db/            驱动 + 迁移执行器 + 仓储
│   ├── domain/        领域服务（流水 / 收入 / 查询 / 导入导出 / 词）
│   ├── ui/            界面
│   ├── browser/       sql.js + IndexedDB
│   └── device/        Capacitor 接线
├── tests/
└── docs/
```

---

## 开发

```bash
cd app
npm install

npm run dev        # 本地预览
npm test           # 全部测试
npm run typecheck  # 类型检查
npm run build      # 生产构建
```

### 用样本数据预览

```
http://localhost:5173/?seed=ledger
```

`app/dev-seed/ledger.jsonl` 是**合成账本**，不含真实消费记录。

### 打 APK

```bash
bash scripts/android-build.sh          # 用当前版本号
bash scripts/android-build.sh --bump minor  # 先升版本再打
```

需要 JDK、Android SDK 与签名密钥。密钥不进仓库。

---

## 文档

| 文档 | 内容 |
|---|---|
| [产品设计](docs/product-design.md) | 数据模型、交互、关键取舍 |
| [标签模型](app/docs/tag-model.md) | 标签语义 |
| [CHANGELOG](CHANGELOG.md) | 版本变更 |

---

## 许可

个人项目，未附许可协议。
