# SevenPaws 整点逗猫棒 API

请求使用 Box 账号 Bearer access token，内容类型为 `application/json`。未认证返回 `401`。

## 赛事状态

`POST /api/v1/pets/social.php` 的状态快照包含 `wand`。该对象包含服务器时间 `server_ms`（Unix 毫秒）、道具状态 `owned`、自由逗猫训练可用状态 `free_practice`、赛事或练习 `round`、训练点数 `training`、最近练习 `last_practice` 和历史首页 `history`。空闲时 `round` 为 `null`。

每个聚会独立比赛，按北京时间整点开始，提前 60 秒倒计时，持续 300 秒。进行中每 6 秒有一次扑抓机会。`round` 提供场次 ID、开始和结束的 Unix 秒数、当前及下一次羽毛轨迹、当前排名及入场后可出手的首个机会编号 `first_beat`。

## 扑抓

`POST /api/v1/pets/wand.php`

```json
{
  "action": "pounce",
  "round": "0123456789abcdef0123456789abcdef",
  "beat": 0,
  "aim": 515,
  "at_ms": 1893654002700
}
```

`aim` 是轨道位置整数，范围为 0–1000。`at_ms` 是按服务器时钟估算的点击时间，由服务器限制可接受的偏差。响应返回 `round`、`beat` 与布尔值 `hit`。同一账号重试同一场次的同一机会会返回原判定。赛事限当前聚会成员，离开后保留已得分数。

## 历史

`POST /api/v1/pets/wand.php` 接受 `{"action":"history"}`，返回账号参加过的已结束聚会赛事，每页最多 8 局。将响应中的 `next_before` 传作下一页的 `before`，其值为 `null` 时已到最后一页。每局包含开始、结束时间和并列名次。居家练习不进入此榜单。

每局榜单中的 `catches` 是本场扑中次数，`first_place_number` 是该猫咪截至本场的累计第一名次数，包含并列第一。所有参赛猫咪都返回该字段，零次返回 `0`。

历史榜单的 `monthly_first_places` 表示该猫咪在这场对局所属的北京时间月份、截至该场累计取得第一名的次数。并列第一的猫咪各计一次。

## 本月领奖台

向同一接口发送 `{"action":"podium"}`。响应中的 `month` 是北京时间月份（`YYYY-MM`），`leaders` 最多三项，每项包括名次 `rank`、冠军次数 `wins` 和该猫咪当前选中的公开外观。统计已结束的整点赛事。冠军次数相同时，先获得本月首胜的猫咪优先，再按账号标识固定顺序。

## 购买和训练

以下写操作发送到 `POST /api/v1/pets/social.php`，并携带 `operation_id`。

| 操作 | 附加字段 |
| --- | --- |
| `buy` | `item: "teaser_wand"`，`currency: "account_coins"`，售价 1500 |
| `wand_free_start` | 猫咪在家且已拥有道具，客户端提供 32 位小写十六进制 `round` |
| `wand_free_finish` | `round` 为本次自由逗猫 ID，`attempts`、`catches` 为自由逗猫实际动作计数；须在服务器计时结束后的 20 秒内提交 |
| `wand_cancel` | `round` 为当前练习 ID |
| `wand_allocate` | `stat` 为 `reach`、`timing`、`focus` 或 `tracking` |

右击桌面猫咪开启「自由逗猫」时，同步开启一段训练。练满 60 秒，至少出手 8 次，且扑中少于 2 次（0 或 1 次），可获 1 点待分配属性值。状态中的 `free_practice_goal` 提供最少出手次数 `min_attempts` 和最多扑中次数 `max_catches`。以北京时间计每天最多 3 点。提前退出、加入聚会或串门会取消练习。

训练等级可持续提高。扑抓范围扩大左右容错，起扑时机提前打开窗口，专注延长收尾窗口，追踪提高移动方向后侧的容错。各项比赛收益随点数增加而递减，本局锁定后加点在下局生效。自由逗猫仍使用其基础动作参数。

上线前执行 `database/076_seven_paws_free_wand_training.sql`，原有点数与已加属性保留。
