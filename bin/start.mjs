#!/usr/bin/env node
// 启动本地诊断交接服务：node bin/start.mjs [--feed 路径] [--port 端口] [--host 地址]
import { HandoffService } from '../src/service.mjs'
import { createApp } from '../src/server.mjs'
import { readFeed, sampleUrl } from '../tools/read-feed.mjs'

const args = process.argv.slice(2)
let feedLocation = sampleUrl
let port = 8787
let host = '127.0.0.1'
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--feed') feedLocation = args[++i]
  else if (args[i] === '--port') port = Number(args[++i])
  else if (args[i] === '--host') host = args[++i]
}

const feed = await readFeed(feedLocation)
const service = new HandoffService(feed)
const app = createApp(service)
app.listen(port, host, () => {
  console.log(`诊断交接服务已就绪：http://${host}:${port}（演练时钟 now=${service.now}，原字段保留到 ${service.rawExpiresAt}）`)
})
