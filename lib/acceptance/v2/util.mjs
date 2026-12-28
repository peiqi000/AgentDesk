import crypto from 'node:crypto';
import path from 'node:path';
import { V2ValidationError } from './errors.mjs';

export const SHA256_RE = /^[a-f0-9]{64}$/;

export function isPlainObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (isPlainObject(value)) {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = canonicalize(value[key]);
    return out;
  }
  return value;
}

export function canonicalJson(value) {
  return JSON.stringify(canonicalize(value));
}

export function toPosix(value) {
  return value.split(path.sep).join('/');
}

export function isInside(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

export function hasWildcard(text) {
  return /[*?]/.test(text);
}

/** 校验并规范化工程内相对路径；拒绝盘符、绝对路径、父目录与 NUL。 */
export function normalizeRelativePath(raw, field, options = {}) {
  const { pattern = false, allowDot = false } = options;
  if (typeof raw !== 'string') throw relativeError(field, `必须是字符串（收到 ${typeof raw}）`);
  if (raw.length === 0 || raw.trim() === '') throw relativeError(field, '不能为空或纯空白');
  if (raw.length > 512) throw relativeError(field, '路径长度超过 512');
  if (raw.includes('\0')) throw relativeError(field, '不能包含 NUL');
  if (/^[A-Za-z]:/.test(raw) || raw.startsWith('/') || raw.startsWith('\\')) {
    throw relativeError(field, '必须是相对工程根的路径，不能是绝对路径或带盘符');
  }
  const normalized = raw.replace(/\\/g, '/');
  const rawSegments = normalized.split('/');
  const segments = [];
  for (const segment of rawSegments) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') throw relativeError(field, '不能包含父目录 ..');
    if (!pattern && /[*?]/.test(segment)) throw relativeError(field, '此处不允许通配符 * 或 ?');
    segments.push(segment);
  }
  if (segments.length === 0) {
    if (allowDot) return '.';
    throw relativeError(field, '不能指向工程根自身');
  }
  return segments.join('/');
}

function relativeError(field, message) {
  return new V2ValidationError(`${field}：${message}`, field);
}

/** 只支持 **、*、? 的路径 glob；结果锚定整条相对路径。 */
export function globToRegExp(pattern) {
  let source = '^';
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i];
    if (char === '*') {
      if (pattern[i + 1] === '*') {
        let end = i + 2;
        while (pattern[end] === '*') end += 1;
        if (pattern[end] === '/') {
          source += '(?:.*/)?';
          i = end;
        } else {
          source += '.*';
          i = end - 1;
        }
      } else {
        source += '[^/]*';
      }
    } else if (char === '?') {
      source += '[^/]';
    } else {
      source += char.replace(/[|\\{}()[\]^$+?.]/g, '\\$&');
    }
  }
  source += '$';
  return new RegExp(source);
}

export function matchesAny(rel, regexes) {
  return regexes.some(regex => regex.test(rel));
}

export function deepFreeze(value) {
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item);
    return Object.freeze(value);
  }
  if (isPlainObject(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    return Object.freeze(value);
  }
  return value;
}

export function deepEqual(a, b) {
  return canonicalJson(a) === canonicalJson(b);
}
