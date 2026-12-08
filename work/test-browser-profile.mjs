import {existsSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir, homedir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {once} from 'node:events';

const owned = new Set();
export function createProfile() {
  const path = mkdtempSync(join(tmpdir(),'baccarat-browser-'));
  owned.add(path);
  return path;
}
function removeProfile(path) {
  if (!owned.has(path) || dirname(resolve(path)) !== resolve(tmpdir())) throw Error('Unknown browser profile');
  rmSync(path,{recursive:true,force:true,maxRetries:8,retryDelay:150});
  owned.delete(path);
}
export async function closeBrowser(browser,path) {
  if (browser.pid && browser.exitCode===null && browser.signalCode===null) {
    const exit = once(browser,'exit');
    browser.kill();
    await exit;
  }
  removeProfile(path);
}
process.once('exit',()=>{for(const path of owned) removeProfile(path)});

export function visualSource(work,name) {
  if (process.env.BACCARAT_VISUALS) return join(process.env.BACCARAT_VISUALS,name);
  const local = join(work,name);
  return existsSync(local) ? local : join(homedir(),'.codex/visualizations/2026/12/06/01a24ce9-bbb1-74a0-8c6a-b8f62ec932b5',name);
}
