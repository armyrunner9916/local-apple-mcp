#!/usr/bin/env node
'use strict';

// The doctor inspects installation files only; it never invokes Apple apps or helpers.
const fs = require('node:fs');
const path = require('node:path');

function configIsValid(config) {
  const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const strings = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string' && item.length > 0 && !item.includes('\0'));
  if (!isObject(config)) return false;
  for (const section of ['mail', 'calendar', 'notes', 'specialDates']) {
    if (config[section] != null && !isObject(config[section])) return false;
  }
  if (config.mail?.accounts !== undefined && !strings(config.mail.accounts)) return false;
  if (config.calendar?.excludedCalendars !== undefined && !strings(config.calendar.excludedCalendars)) return false;
  for (const key of ['defaultFolder', 'scriptsFolder']) {
    if (config.notes?.[key] !== undefined && (typeof config.notes[key] !== 'string' || !config.notes[key] || config.notes[key].includes('\0'))) return false;
  }
  for (const key of ['birthdays', 'anniversaries', 'holidays']) {
    const dates = config.specialDates?.[key];
    if (dates === undefined) continue;
    if (!Array.isArray(dates) || !dates.every((date) => {
      if (!isObject(date) || typeof date.name !== 'string' || !date.name.trim()) return false;
      if (!Number.isInteger(date.month) || date.month < 1 || date.month > 12) return false;
      const hasDay = Number.isInteger(date.day) && date.day >= 1 && date.day <= new Date(Date.UTC(2000, date.month, 0)).getUTCDate();
      if (key === 'holidays' && date.dynamic !== undefined) {
        return ['second_sunday', 'third_sunday', 'first_sunday_after_labor_day'].includes(date.dynamic);
      }
      return hasDay && (date.year === undefined || (Number.isInteger(date.year) && date.year >= 1));
    })) return false;
  }
  return true;
}

function runDoctor({ root = __dirname, platform = process.platform, nodeVersion = process.versions.node } = {}) {
  const lines = [];
  let failed = false;
  const check = (ok, message, remedy) => {
    lines.push(`${ok ? 'OK' : 'FAIL'}: ${message}${!ok && remedy ? ` — ${remedy}` : ''}`);
    if (!ok) failed = true;
  };
  check(platform === 'darwin', 'macOS', 'run this server on macOS 14 or later');
  const major = Number(String(nodeVersion).split('.')[0]);
  check(Number.isInteger(major) && major >= 18, 'Node.js 18 or later', 'install Node.js 18 or later');
  for (const helper of ['calendar_helper', 'photos_helper']) {
    let executable = false;
    try {
      const file = path.join(root, helper);
      executable = fs.statSync(file).isFile();
      fs.accessSync(file, fs.constants.X_OK);
    } catch { executable = false; }
    check(executable, `${helper} exists and is executable`, 'run ./build.sh');
    if (executable) {
      try {
        if (fs.statSync(path.join(root, `${helper}.swift`)).mtimeMs > fs.statSync(path.join(root, helper)).mtimeMs) {
          lines.push(`WARN: ${helper} may be out of date — run ./build.sh.`);
        }
      } catch {
        // Source might not be present in a packaged installation.
      }
    }
  }
  const configPath = path.join(root, 'config.json');
  try {
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const valid = configIsValid(config);
    check(valid, 'config.json has valid JSON and recognized field types', 'check config.example.json');
    if (valid) {
      if (!config.mail?.accounts?.length) lines.push('WARN: Mail accounts are not configured; set mail.accounts in config.json to use read_mail.');
      const allowed = {
        '': ['mail', 'calendar', 'notes', 'specialDates'],
        mail: ['accounts'], calendar: ['excludedCalendars'],
        notes: ['defaultFolder', 'scriptsFolder'],
        specialDates: ['birthdays', 'anniversaries', 'holidays'],
      };
      if (Object.keys(config).some((key) => !allowed[''].includes(key)) ||
          Object.keys(allowed).filter(Boolean).some((section) => config[section] && Object.keys(config[section]).some((key) => !allowed[section].includes(key)))) {
        lines.push('WARN: config.json contains unrecognized fields; compare its keys with config.example.json.');
      }
    }
  } catch (error) {
    if (error.code === 'ENOENT') {
      lines.push('INFO: config.json not found; defaults apply and Mail accounts are not configured.');
    } else {
      check(false, 'config.json can be read and parsed', 'check the JSON and file permissions');
    }
  }
  lines.push('UNVERIFIED: macOS version, Apple permissions, account access, and client connectivity. No Apple data was accessed and no permissions were requested.');
  return { lines, exitCode: failed ? 1 : 0 };
}

if (require.main === module) {
  const result = runDoctor();
  process.stdout.write(result.lines.join('\n') + '\n');
  process.exitCode = result.exitCode;
}

module.exports = { runDoctor };
