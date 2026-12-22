#!/usr/bin/env node
/**
 * 一次性创建发布/拒绝流程需要的标签
 *   GITHUB_TOKEN=xxx GITHUB_REPOSITORY=owner/repo node scripts/setup-labels.mjs
 */
import { ctx, ensureLabel } from './lib/gh.mjs';

const LABELS = [
  ['submission', '1d76db', '用户投稿(自动)'],
  ['approved', '0e8a16', '审核通过,触发自动发布'],
  ['published', '0e8a16', '已发布到源'],
  ['publish-failed', 'd73a4a', '自动发布失败,需人工处理'],
  ['rejected', 'b60205', '投稿未通过审核'],
  ['reject/copyright', 'b60205', '拒绝:版权或授权存疑'],
  ['reject/signature', 'b60205', '拒绝:签名无效或装不上'],
  ['reject/malware', 'b60205', '拒绝:安全风险'],
  ['reject/incomplete', 'b60205', '拒绝:信息不完整或直链不可用'],
  ['reject/duplicate', 'b60205', '拒绝:重复投稿'],
  ['reject/policy', 'b60205', '拒绝:不符合收录范围'],
];

const c = ctx();
for (const [name, color, description] of LABELS) {
  await ensureLabel(name, color, description, c.token);
  console.log('✓ ' + name);
}
console.log(`\n已就绪：${LABELS.length} 个标签`);
