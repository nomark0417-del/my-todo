#!/usr/bin/env node
import { execSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const rootDir = path.dirname(new URL(import.meta.url).pathname);
const cleanRoot = process.platform === 'win32' && rootDir.startsWith('/') ? rootDir.slice(1) : rootDir;
process.chdir(cleanRoot);

const wranglerFile = path.join(cleanRoot, 'wrangler.jsonc');
const DB_NAME = 'sinabro_todo_personal_db';

function runInherit(cmd, args) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32' });
  return r.status === 0;
}

function runCapture(cmd) {
  return execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(question, (ans) => { rl.close(); resolve(ans.trim()); }));
}

async function main() {
  console.log('\n======================================================');
  console.log('  시나브로 투두 v5.0.0 — 개인 DB & Cloudflare Pages 배포');
  console.log('======================================================\n');

  try {
    runCapture('npx --yes wrangler --version');
  } catch {
    console.log('📦 wrangler를 준비합니다...');
  }

  let loggedIn = false;
  try {
    const who = runCapture('npx --yes wrangler whoami');
    if (who && !who.includes('not authenticated') && !who.includes('You are not logged in')) {
      loggedIn = true;
      console.log('✅ 현재 로그인된 Cloudflare 계정을 확인했습니다.\n');
    }
  } catch {}

  if (!loggedIn) {
    console.log('🔑 본인 소유의 Cloudflare 계정으로 로그인합니다 (브라우저 창이 열립니다)...');
    if (!runInherit('npx', ['--yes', 'wrangler', 'login'])) {
      console.error('❌ Cloudflare 로그인에 실패했습니다. 다시 시도해 주세요.');
      process.exit(1);
    }
  }

  let wranglerText = fs.readFileSync(wranglerFile, 'utf8');
  const nameMatch = wranglerText.match(/"name"\s*:\s*"([^"]+)"/);
  let projectName = nameMatch ? nameMatch[1] : 'my-sinabro-todo';

  if (projectName === 'my-sinabro-todo') {
    const rand = Math.random().toString(36).slice(2, 6);
    const defaultName = `sinabro-todo-${rand}`;
    console.log(`🌐 나만의 Pages 주소를 정해주세요 (소문자 영문·숫자·하이픈만 가능)`);
    const input = await ask(`   프로젝트 이름 [엔터 시 ${defaultName}]: `);
    projectName = (input || defaultName).toLowerCase().replace(/[^a-z0-9-]/g, '') || defaultName;
    wranglerText = wranglerText.replace(/"name"\s*:\s*"[^"]+"/, `"name": "${projectName}"`);
    fs.writeFileSync(wranglerFile, wranglerText, 'utf8');
    console.log(`✅ 프로젝트 이름 설정: ${projectName}\n`);
  }

  if (wranglerText.includes('YOUR_D1_DATABASE_ID_HERE')) {
    console.log(`🗄️  개인 Cloudflare D1 데이터베이스(${DB_NAME})를 준비합니다...`);
    let dbId = '';
    try {
      const out = runCapture(`npx --yes wrangler d1 create ${DB_NAME}`);
      const m = out.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
      if (m) dbId = m[0];
    } catch {
      try {
        const listJson = runCapture('npx --yes wrangler d1 list --json');
        const list = JSON.parse(listJson);
        const found = Array.isArray(list) ? list.find((d) => d.name === DB_NAME) : null;
        if (found && found.uuid) dbId = found.uuid;
      } catch {}
    }

    if (!dbId) {
      console.error('❌ D1 데이터베이스 ID를 자동으로 찾지 못했습니다. Cloudflare 대시보드에서 D1 생성 후 wrangler.jsonc에 database_id를 직접 입력해 주세요.');
      process.exit(1);
    }

    wranglerText = wranglerText.replace('YOUR_D1_DATABASE_ID_HERE', dbId);
    fs.writeFileSync(wranglerFile, wranglerText, 'utf8');
    console.log(`✅ D1 ID 연결 완료: ${dbId}\n`);
  }

  console.log('📐 데이터베이스 테이블(todo_users, todo_sessions, todo_sync)을 생성합니다...');
  if (!runInherit('npx', ['--yes', 'wrangler', 'd1', 'execute', DB_NAME, '--remote', '--file=schema.sql', '--yes'])) {
    console.error('❌ 스키마 적용에 실패했습니다.');
    process.exit(1);
  }

  console.log(`\n🚀 Cloudflare Pages 프로젝트(${projectName})를 확인/생성하고 배포합니다...`);
  try {
    runCapture(`npx --yes wrangler pages project create ${projectName} --production-branch=main --force`);
  } catch {}

  if (!runInherit('npx', ['--yes', 'wrangler', 'pages', 'deploy', 'public', `--project-name=${projectName}`])) {
    console.error('❌ Pages 배포에 실패했습니다. 프로젝트 이름이 이미 다른 사람에게 사용 중이라면 wrangler.jsonc의 "name"을 바꾼 뒤 다시 실행하세요.');
    process.exit(1);
  }

  console.log('\n🎉 배포가 완료되었습니다!');
  console.log(`👉 접속 주소: https://${projectName}.pages.dev`);
  console.log(`👉 사용 포스터: https://${projectName}.pages.dev/poster.html`);
  console.log('👉 접속 후 상단 [동기화 · 내 DB] → [새 계정 만들기]로 본인만의 계정을 생성하세요.\n');
}

main().catch((err) => {
  console.error('❌ 오류:', err?.message || err);
  process.exit(1);
});
