import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFeed } from '../tools/read-feed.mjs'

test("编号在不同代理重复，同案已取用记录先于更正和重分类", async () => {
  const input = await readFeed()
  assert.equal(input.dataRows[0][1].eventId, input.dataRows[1][1].uid)
  assert.notEqual(input.dataRows[0][0], input.dataRows[1][0])
  assert.deepEqual(input.dataRows[0][1], input.dataRows[2][1])
  assert.ok(input.events.find(row => row[1] === 'claim')[0] < input.events.find(row => row[1] === 'assignment-correction')[0])
})
