import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { UpdatePanel, setLocale } from '../dist/index.js';

test('UpdatePanel renders idle, checking, up-to-date, available with forceUpdate & notes, downloading, downloaded, iOS sideload, and error states', () => {
  setLocale('zh-CN');

  const idleHtml = renderToStaticMarkup(
    React.createElement(UpdatePanel, {
      actions: { onCheckForUpdates: () => {} },
    }),
  );
  assert.match(idleHtml, /settings-update-check-btn/);
  assert.match(idleHtml, /检查更新/);

  const availHtml = renderToStaticMarkup(
    React.createElement(UpdatePanel, {
      update: {
        status: 'available',
        currentVersion: '0.1.0',
        platformKey: 'win-x64-nsis',
        canAutoInstall: true,
        latestVersion: '0.3.0',
        forceUpdate: true,
        combinedNotesMarkdown: '## v0.3.0\n- Auto update notes',
        downloadUrl: 'https://github.com/heyhongbro/hermes-flux/releases/download/v0.3.0/setup.exe',
      },
      actions: {
        onCheckForUpdates: () => {},
        onDownloadUpdate: () => {},
      },
    }),
  );
  assert.match(availHtml, /settings-update-force-banner/);
  assert.match(availHtml, /settings-update-notes/);
  assert.match(availHtml, /Auto update notes/);
  assert.match(availHtml, /settings-update-download-btn/);

  const portableHtml = renderToStaticMarkup(
    React.createElement(UpdatePanel, {
      update: {
        status: 'available',
        currentVersion: '0.1.0',
        platformKey: 'win-x64-portable',
        canAutoInstall: false,
        latestVersion: '0.3.0',
        downloadUrl: 'https://github.com/heyhongbro/hermes-flux/releases/download/v0.3.0/portable.exe',
      },
      actions: {
        onOpenUpdateUrl: () => {},
      },
    }),
  );
  assert.match(portableHtml, /settings-update-open-url-btn/);

  const downloadingHtml = renderToStaticMarkup(
    React.createElement(UpdatePanel, {
      update: {
        status: 'downloading',
        currentVersion: '0.1.0',
        platformKey: 'win-x64-nsis',
        canAutoInstall: true,
        downloadPercent: 55,
      },
    }),
  );
  assert.match(downloadingHtml, /55%/);

  const downloadedHtml = renderToStaticMarkup(
    React.createElement(UpdatePanel, {
      update: {
        status: 'downloaded',
        currentVersion: '0.1.0',
        platformKey: 'win-x64-nsis',
        canAutoInstall: true,
        latestVersion: '0.3.0',
      },
      actions: { onInstallUpdate: () => {} },
    }),
  );
  assert.match(downloadedHtml, /settings-update-install-btn/);

  setLocale('en-US');
  const checkingHtml = renderToStaticMarkup(
    React.createElement(UpdatePanel, {
      update: { status: 'checking', currentVersion: '0.1.0', platformKey: 'mac-arm64-zip', canAutoInstall: true },
      actions: { onCheckForUpdates: () => {} },
    }),
  );
  assert.match(checkingHtml, /Checking for updates/);
  const iosHtml = renderToStaticMarkup(
    React.createElement(UpdatePanel, {
      update: {
        status: 'available',
        currentVersion: '0.1.0',
        platformKey: 'ios-ipa',
        canAutoInstall: false,
        latestVersion: '0.3.0',
        downloadUrl: 'https://github.com/heyhongbro/hermes-flux/releases/download/v0.3.0/app.ipa',
        altStoreSourceUrl: 'https://flux.example.com/updates/stable/altstore-source.json',
      },
      actions: {
        onOpenUpdateUrl: () => {},
        onCopyAltStoreSource: () => {},
      },
    }),
  );
  assert.match(iosHtml, /settings-update-altstore-btn/);
  assert.match(iosHtml, /settings-update-copy-source-btn/);

  const upToDateHtml = renderToStaticMarkup(
    React.createElement(UpdatePanel, {
      update: { status: 'up-to-date', currentVersion: '0.3.0', platformKey: 'mac-arm64-zip', canAutoInstall: true },
    }),
  );
  assert.match(upToDateHtml, /latest version/i);

  const errorHtml = renderToStaticMarkup(
    React.createElement(UpdatePanel, {
      update: {
        status: 'error',
        currentVersion: '0.1.0',
        platformKey: 'mac-arm64-zip',
        canAutoInstall: true,
        errorMessage: 'timeout',
      },
    }),
  );
  assert.match(errorHtml, /timeout/);
  assert.match(errorHtml, /text-destructive/);
});
