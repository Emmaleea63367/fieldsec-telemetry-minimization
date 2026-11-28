# 终端告警中身份关联与日志最小披露

这里保存本机演练用的合成观测。标识、内容和回执只对应本地样本。

## 资料与字段

`fixtures/observations.json` 保存各来源的观测、目录或回执。演练中的时钟与机器墙钟无关。条目未给时间时属于输入的起始状态。不同来源给出的回执只描述各自看到的事实。

sources 说明各代理的事件 ID 字段及主体键字段。dataRows 合成诊断，caseRoles 给账号、案件、跨馆作用域和用途。assignments 给机器身份与在有效区间借用归属。fieldRules 给字段等级，分类变更以事件明示。
events 给带时刻的现场处置回执、关联更正和工作集取用证据。原始字段内容为合成别名。
时段开始含、结束不含。assignment-correction 给资料覆盖的有效时间而不修改已执行记录。原字段保留期限见 rawExpiresAt，可见工作集引用按案件限用。

worksets 依次列工作集编号、案件、申请人和原始记录身份。claim 是受管查看端确认取用的回执。device-observe 是已经下发的旧处置在终端上仍被观察到的状态。

## 本地读取

使用 Node.js 22.23.4，依赖 Node.js 自带模块。

```sh
npm ci --offline --ignore-scripts
npm test
npm run inspect
```

资料查看命令输出各顶层资料项的记录数量。其可选参数是另一个 JSON 观测文件的路径。测试检查合成样本的关系与读取；资料查看不向真实设备或存储提交处置操作。

## 诊断交接服务

`src/` 提供运行在主办方本地的诊断交接服务，全部状态在进程内存中，演练时钟与机器墙钟无关。

```sh
npm start              # 加载 fixtures/observations.json，监听 127.0.0.1:8787
npm start -- --feed 其他.json --port 9000
npm run drill          # 在合成样本上完整走查一遍
```

### 身份与合并

- 两种代理的事件身份字段不同（`sources` 标明），去重合并只看（来源, 事件身份）。
- 共享账号、相同机器名、后来更正的借用关系都不当同一主体；更正只标注观察的次要字段，不改动记录主体。
- 上报暂缺字段的记录进入有时限的复审范围（期限即 `rawExpiresAt`），可补齐、确认或驳回。

### 披露与引用

- 字段分级：`case-share`（可披露证据）< `site-only` < `local-restricted`；未列级字段按 `local-restricted` 处理。分类变更以 `classify` 事件生效。
- 关联结论（thread）与可披露证据分开保存：跨馆只看到“哪些匿名引用相关”，本地安全组才见成员键与依据。
- 匿名引用按案件派生，同案可查询；同一台机器在另一个案件是另一个引用，不能复用。
- 本地处置人员只有在案件与场馆都对上职责时才看得到批准原字段；跨馆调查员只到 `case-share`。

### 处置、更正与工作集

- `device-action` 下发即留痕。迟到的 `assignment-correction` 只按“下发时刻是否落入更正区间”判定原指向是否失效，不一概撤回，也不抹掉旧指令曾指向的端点。
- 外部工作集随权限（`revoke`）与分类（`classify`）变化失效；受管查看端确认取走（`claim`）的内容纳入跟进。

### 值班查询与接口

- `GET /duty/disposition-support?case=`：哪个信号还支持当前处置。
- `GET /duty/workset-scope`：哪个外部工作集仍有正当范围（含失效原因与跟进）。
- `GET /duty/raw-retention`：暂存原字段何时到期；`POST /maintenance/expire-raw` 到期处理（未确认的一律处置）。
- 案件视图：`GET /cases/:case/records?as=`、`GET /cases/:case/refs/:ref?as=`、`GET /cases/:case/threads?as=`；复审：`GET /review/queue`、`POST /review/confirm|complete|reject`；工作集：`POST /worksets`、`POST /worksets/:id/claim`；留痕：`GET /audit`。
- 查询可用 `at` 指定评估时刻。`/review`、`/duty`、`/maintenance`、`/audit` 是值班侧端点，实际部署应放在本机认证之后。
