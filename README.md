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
