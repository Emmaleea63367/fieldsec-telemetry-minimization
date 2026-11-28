import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFeed } from '../tools/read-feed.mjs'

test("编号在不同代理重复，同案已取用记录先于更正和重分类", async () => {
  const input = await readFeed()
  assert.equal(input.dataRows[0][1].eventId, input.dataRows[1][1].uid)
  assert.notEqual(input.dataRows[0][0], input.dataRows[1][0])
  assert.deepEqual(input.dataRows[0][1], input.dataRows[2][1])
  assert.ok(input.events.find(row => row[1] === 'claim')[0] < input.events.find(row => row[1] === 'assignment-correction')[0])
  const claims = input.events.filter(row => row[1] === 'claim')
  assert.equal(new Set(claims.map(row => row[3])).size, 2)
  for (const claim of claims) {
    const workset = input.worksets.find(row => row[0] === claim[4])
    assert.deepEqual(workset.slice(1, 3), [claim[3], claim[2]])
    assert.equal(workset[3][0][1], 'm1')
  }
  assert.notEqual(input.worksets[0][3][0][0], input.worksets[1][3][0][0])
})
