# SevenPaws 聚会 API

## 接口

`POST /api/v1/pets/social.php`

请求需携带 Box 账号的 Bearer access token，内容类型为 `application/json`。写操作都需要 `operation_id`，长度 16–64，仅允许字母、数字和连字符。同一账号以操作编号进行幂等处理。

## 开始或加入聚会

```json
{
  "action": "party_join",
  "target": "在线猫咪的 user_id",
  "operation_id": "32位十六进制操作编号"
}
```

操作会立即创建或加入共同聚会，不需要好友关系或对方确认。目标账号须在线，最多 6 只猫。正在串门或已加入其他聚会的猫不能加入。

成功响应包含完整状态快照。`party` 对象的 `id` 是聚会标识，`joined_at` 是当前账号加入时间，`members` 是参与猫咪资料列表。未参加聚会时 `party` 为 `null`。快照还包含 `party_capacity`，当前值为 6。目录猫咪对象包含 `party_id` 和 `party_size`。

```json
{
  "party": {
    "id": "聚会标识",
    "joined_at": 1797292800,
    "members": []
  },
  "party_capacity": 6
}
```

## 回家

```json
{
  "action": "party_leave",
  "party": "当前聚会标识",
  "operation_id": "32位十六进制操作编号"
}
```

从每只猫加入聚会起，服务端每满 3 分钟扣 1 点饱食度，每满 1 分钟加 1 点心情。饱食度耗尽时该猫自动回家。最后剩下的一只猫也会自动回家。单只猫从加入起持续聚会至少 900 秒后回家，可领取一次返程宝箱。

## 桌面互动

`capabilities.party_interactions` 为 `true` 时，客户端可在同一接口发送 `party_interact`。请求携带当前 `party` 标识和 `operation_id`。服务端从登录账号确定发起猫咪，校验目标仍在同一场聚会。

```json
{
  "action": "party_interact",
  "party": "当前聚会标识",
  "operation_id": "32位十六进制操作编号",
  "kind": "touch",
  "target": "同场猫咪的 user_id",
  "gesture": "chin",
  "pet_x": 0.25
}
```

| `kind` | 附加字段 | 行为 |
| --- | --- | --- |
| `touch` | `target`、`gesture`、可选 `pet_x` | `gesture` 支持 `head`、`chin`、`nose`、`pat`、`tail`。`pet_x` 是 −1 到 1 的相对横坐标，默认 0。单账号 350 毫秒内最多发布一次，事件保留 5 秒。 |
| `pair` | `target`、`mode` | `groom`（互相舔毛）、`fight`（快速拍爪）持续 18 秒。`beside`（并排陪坐）、`cotype`（共敲键盘）持续到其中一方结束、离场或进入整点逗猫棒倒计时。 |
| `pair_end` | `pair` | 仅双猫互动的参与方可结束。`pair` 必须匹配当前 `pair.id`。 |
| `prop` | `mode` | 本猫在当前聚会选择 `cushion`（猫窝）、`book`（小书）、`scratcher`（猫抓板）或 `none`。离场后清除选择。 |
| `yarn_start` | 无 | 持有金币商店的 `wool_ball` 才可发起。一场只有一颗球，按加入时间及账号标识循环传递。 |
| `yarn_pass` | `ball`、`turn` | 球到达后由当前接球方确认传出。每位参与者都能接球，无需购买毛线球。接球方离场时跳过该成员，球落地 10 秒未传出则结束。 |

`party.interactions` 在场内随完整状态快照同步。快照中的时间以 Unix 毫秒表示，`server_ms` 可用于对齐本地时钟。

| 字段 | 数据 |
| --- | --- |
| `pair` | 当前双猫互动或 `null`。包含 `id`、`kind`、`actor`、`target`、`started_ms`、`expires_ms`。持续互动的 `expires_ms` 为 `null`。 |
| `touches` | 仍有效的摸猫事件。包含 `id`、`kind`、`actor`、`target`、`pet_x`、`at_ms`。客户端用 `actor` 和 `id` 去重播放。 |
| `props` | 按猫咪 `user_id` 索引的陪伴道具。 |
| `yarn` | 当前传球或 `null`。包含 `id`、`turn`、`from`、`to`、`started_ms`、`ready_ms`、`expires_ms`。接球方离场时，下一次传球的 `from` 可能是刚离场的账号。 |
| `yarn_owned` | 当前登录账号是否持有毛线球。 |

双猫动作与传球互斥，均在操作受理 1,300 毫秒后开始。毛线球飞行 480 毫秒。整点逗猫棒倒计时与比赛期间暂停摸猫、双猫动作和传球，陪伴道具选择保留。传球不会消耗道具或结算奖励。

## 数据库

迁移文件 `database/074_seven_paws_parties.sql` 创建 `pet_party_members`，以 `user_id` 保证每只猫同时只属于一个聚会，记录聚会 ID、加入时间和最近结算时间；账号删除时通过外键级联清理。迁移可重复执行。

在已有聚会数据库上执行 `database/077_seven_paws_party_interactions.sql`，再发布新版 `_app/pet_party_interactions.php`、`_app/pet_parties.php`、`_app/pet_wand.php` 和 `_app/pets.php`。迁移创建 `pet_party_interactions` 按聚会保存短期互动状态，聚会解散时清理。升级期间如果数据库尚无该表，新版服务端仍可处理原有聚会操作，并返回 `capabilities.party_interactions: false`。

## 错误响应

业务错误使用 JSON `{ "code": "...", "message": "..." }`，并返回对应 HTTP 状态码。未登录或无效令牌返回 `401`。参数无效返回 `400`，无权结束互动返回 `403`。满员、离线、跨聚会加入或当前状态不允许操作时返回 `409`。重放同一操作编号会返回最新快照且跳过已经执行的操作。聚会互动请求中的 `search` 只筛选响应中的猫咪目录，重试时可以更换此值。
