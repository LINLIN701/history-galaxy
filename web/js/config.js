/**
 * config.js — 部署时要改的唯一一处
 *
 * AUTH_BASE 留空 = 登录功能未启用，站点一切照常（收藏只存本机）。
 * 部署完 worker/ 之后，把地址填进来，例如：
 *   export const AUTH_BASE = 'https://history-galaxy-auth.abc123.workers.dev';
 */

export const AUTH_BASE = '';
