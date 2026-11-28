// Il Conto extension: the background's entry (ADR-1002, ADR-1041).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Works as Chrome's service worker (Manifest V3) and Firefox's background
// page (Manifest V2). Firefox's manifest lists the scripts below; Chrome's
// service worker can't, so it loads them here: pdf.js for adapters'
// ctx.pdf.read (runner/pdf.js), Il Conto's runtime, recipe adapter and
// shared source pages (vendor/ilconto), then the runner's scripts, the last
// of which (runner/background.js) builds the runner and its listeners.
// Everything the extension does runs through the runner: the content
// scripts it had before (content/*.js), their panel relays and their
// per-bank header captures are gone (ADR-1041).
'use strict';

if (typeof importScripts === 'function') {
  // pdf.js's worker script too: it sets globalThis.pdfjsWorker, which pdf.js
  // uses as an in-thread "fake worker" (a service worker can't start one).
  if (typeof pdfjsLib === 'undefined') {
    try {
      importScripts('/lib/pdf.min.js', '/lib/pdf.worker.min.js');
    } catch (e) {
      console.error('[Il Conto] pdf.js did not load in the service worker:', e);
    }
  }
  if (typeof IlContoAdapterRuntime === 'undefined') {
    importScripts(
      '/vendor/ilconto/adapter-runtime.js',
      '/vendor/ilconto/recipe-adapter.js',
      '/vendor/ilconto/source-pages.js',
      '/vendor/libs/libs.js',
      '/runner/guard.js',
      '/runner/activity.js',
      '/runner/privacy.js',
      '/runner/pause.js',
      '/runner/capture.js',
      '/runner/community.js',
      '/runner/minisign.js',
      '/runner/catalogue.js',
      '/runner/pdf.js',
      '/runner/runs.js',
      '/runner/ilconto.js',
      '/runner/export-all.js',
      '/runner/rdap.js',
      '/runner/background.js',
    );
  }
}
if (typeof pdfjsLib !== 'undefined') {
  pdfjsLib.GlobalWorkerOptions.workerSrc = (globalThis.browser || chrome).runtime.getURL('lib/pdf.worker.min.js');
}
