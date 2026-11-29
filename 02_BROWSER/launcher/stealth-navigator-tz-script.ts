import type { StealthScriptContext } from './launcher-shared.js';

/**
 * Generates WebDriver & automation artifact masking, Chrome runtime mocking,
 * Navigator overrides, and Timezone / Date / Intl spoofing.
 */
export function buildStealthNavigatorTzSection(ctx: StealthScriptContext): string {
  const {
    isCamoufox,
    hardwareConcurrency,
    deviceMemory,
    platformStr,
    maxTouchPoints,
    languagesList,
  } = ctx;

  return `
  // -------------------------------------------------------------
  // 1. Automation & WebDriver Masking
  // -------------------------------------------------------------
  try {
    if (typeof Navigator !== 'undefined' && Navigator.prototype) {
      var proto = Navigator.prototype;
      var origWbDesc = Object.getOwnPropertyDescriptor(proto, 'webdriver');
      var nativeWbClean = Boolean(
        typeof navigator !== 'undefined' &&
        navigator.webdriver === false &&
        !Object.prototype.hasOwnProperty.call(navigator, 'webdriver') &&
        origWbDesc &&
        origWbDesc.get &&
        origWbDesc.get.name === 'get webdriver' &&
        String(origWbDesc.get).indexOf('[native code]') !== -1
      );
      if (!nativeWbClean) {
        var getterObj = {
          get webdriver() { return false; }
        };
        var fallbackGetter = Object.getOwnPropertyDescriptor(getterObj, 'webdriver').get;
        var targetGetter = (origWbDesc && origWbDesc.get && origWbDesc.get.name === 'get webdriver')
          ? origWbDesc.get
          : fallbackGetter;
        var proxyWebdriver = new Proxy(targetGetter, {
          apply: function(target, thisArg, argumentsList) {
            if (origWbDesc && typeof origWbDesc.get === 'function') {
              origWbDesc.get.apply(thisArg, argumentsList);
            } else if (!thisArg || !(thisArg instanceof Navigator)) {
              throw new TypeError("Failed to execute 'webdriver' on 'Navigator': Illegal invocation");
            }
            return false;
          }
        });
        Object.defineProperty(proto, 'webdriver', {
          get: proxyWebdriver,
          enumerable: true,
          configurable: true
        });
        registerNative(proxyWebdriver, 'get webdriver', targetGetter);
        if (origWbDesc && typeof origWbDesc.get === 'function') {
          registerNative(origWbDesc.get, 'get webdriver');
        }
      }
    }
    if (typeof navigator !== 'undefined' && Object.prototype.hasOwnProperty.call(navigator, 'webdriver')) {
      try { delete navigator.webdriver; } catch(e) { void 0; /* page-context stealth isolation */ }
    }
  } catch(e) { void 0; /* page-context stealth isolation */ }

  // Remove Chromedriver / automation artifacts (pattern-based sweep)
  try {
    var windowPropNames = Object.getOwnPropertyNames(window);
    var autoRegex = /^(\\$?cdc_|__webdriver|__selenium|__fxdriver)/;
    for (var aIdx = 0; aIdx < windowPropNames.length; aIdx++) {
      if (autoRegex.test(windowPropNames[aIdx])) {
        try { delete window[windowPropNames[aIdx]]; } catch(e) { void 0; /* page-context stealth isolation */ }
      }
    }
  } catch(e) { void 0; /* page-context stealth isolation */ }

  // Chrome Object Minimal Baseline Parity (never fabricate fake window.chrome.runtime on regular origins)
  if (!${isCamoufox}) {
    try {
      if (!window.chrome) { window.chrome = {}; }
      if (!window.chrome.app) {
        var appGetDetails = function getDetails() { return null; };
        var appGetIsInstalled = function getIsInstalled() { return false; };
        var appRunningState = function runningState() { return 'cannot_run'; };
        registerNative(appGetDetails, 'getDetails');
        registerNative(appGetIsInstalled, 'getIsInstalled');
        registerNative(appRunningState, 'runningState');
        window.chrome.app = {
          isInstalled: false,
          InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' },
          RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' },
          getDetails: appGetDetails,
          getIsInstalled: appGetIsInstalled,
          runningState: appRunningState
        };
      }
    } catch(e) { void 0; /* page-context stealth isolation */ }
  }

  // -------------------------------------------------------------
  // 2. Hardware Navigator Overrides & Locale/Languages
  // -------------------------------------------------------------
  try {
    function navValuesMatch(actual, expected) {
      if (Array.isArray(expected) && Array.isArray(actual)) {
        if (actual.length !== expected.length) return false;
        for (var li = 0; li < expected.length; li++) {
          if (actual[li] !== expected[li]) return false;
        }
        return true;
      }
      return actual === expected;
    }

    function spoofNavigator(prop, value) {
      var desc = Object.getOwnPropertyDescriptor(Navigator.prototype, prop);
      if (
        typeof navigator !== 'undefined' &&
        !Object.prototype.hasOwnProperty.call(navigator, prop) &&
        desc &&
        typeof desc.get === 'function' &&
        String(desc.get).indexOf('[native code]') !== -1
      ) {
        try {
          if (navValuesMatch(desc.get.call(navigator), value)) {
            return;
          }
        } catch(e) { void 0; /* page-context stealth isolation */ }
      }
      if (typeof navigator !== 'undefined' && Object.prototype.hasOwnProperty.call(navigator, prop)) {
        try { delete navigator[prop]; } catch(e) { void 0; /* page-context stealth isolation */ }
      }
      var dummy = { get [prop]() { return value; } };
      var fallbackGetter = Object.getOwnPropertyDescriptor(dummy, prop).get;
      var targetGetter = (desc && desc.get && desc.get.name === 'get ' + prop) ? desc.get : fallbackGetter;
      var proxy = new Proxy(targetGetter, {
        apply: function(target, thisArg, argumentsList) {
          if (desc && typeof desc.get === 'function') {
            try {
              desc.get.apply(thisArg, argumentsList);
            } catch (navErr) {
              throw stripExtStack(navErr);
            }
          } else if (!thisArg || !(thisArg instanceof Navigator)) {
            throw new TypeError("Failed to execute '" + prop + "' on 'Navigator': Illegal invocation");
          }
          if (!thisArg || !(thisArg instanceof Navigator)) {
            throw new TypeError("Failed to execute '" + prop + "' on 'Navigator': Illegal invocation");
          }
          return value;
        }
      });
      Object.defineProperty(Navigator.prototype, prop, {
        get: proxy,
        enumerable: desc ? desc.enumerable : true,
        configurable: desc ? desc.configurable : true
      });
      registerNative(proxy, 'get ' + prop, targetGetter);
      if (desc && typeof desc.get === 'function') registerNative(desc.get, 'get ' + prop);
    }

    spoofNavigator('hardwareConcurrency', ${hardwareConcurrency});
    spoofNavigator('deviceMemory', ${deviceMemory});
    spoofNavigator('platform', ${JSON.stringify(platformStr)});
    spoofNavigator('maxTouchPoints', ${maxTouchPoints});
    spoofNavigator('language', ${JSON.stringify(languagesList[0] || 'en-US')});
    spoofNavigator('languages', Object.freeze(${JSON.stringify(languagesList)}));

    // -------------------------------------------------------------
    // Timezone Spoofing (Intl.DateTimeFormat & Date.prototype.getTimezoneOffset)
    // FIX-3: Retained JS timezone proxies because FIX-0 proved native --tz and env TZ
    // are no-ops on Windows Chromium and CDP Emulation does not cover Web Workers/Service Workers.
    // Guarded with !mahiTzApplied and registerNative for descriptor integrity.
    // -------------------------------------------------------------
    if (targetTz && !mahiTzApplied) {
      var nativeTzMatched = isTzAlreadyNative(targetTz);
      var currentNativeTz = '';
      try {
        if (typeof Intl !== 'undefined' && Intl.DateTimeFormat) {
          currentNativeTz = new Intl.DateTimeFormat().resolvedOptions().timeZone || '';
        }
      } catch(e) { currentNativeTz = ''; }

      if (nativeTzMatched && currentNativeTz && currentNativeTz !== targetTz && typeof Intl !== 'undefined' && Intl.DateTimeFormat) {
        try {
          // Offset & DST already match natively via CDP/OS; normalize only canonical alias string (e.g. Asia/Calcutta -> Asia/Kolkata)
          var aliasExplicitMap = typeof WeakMap !== 'undefined' ? new WeakMap() : null;
          var origAliasDTF = Intl.DateTimeFormat;
          var proxyAliasDTF = new Proxy(origAliasDTF, {
            apply: function(target, thisArg, args) {
              var options = args[1];
              var hasExplicitTz = Boolean(options && options.timeZone);
              var inst = Reflect.apply(target, thisArg, args);
              if (aliasExplicitMap && inst && typeof inst === 'object') {
                aliasExplicitMap.set(inst, hasExplicitTz);
              }
              return inst;
            },
            construct: function(target, args, newTarget) {
              var options = args[1];
              var hasExplicitTz = Boolean(options && options.timeZone);
              var inst = Reflect.construct(target, args, newTarget === proxyAliasDTF ? target : newTarget);
              if (aliasExplicitMap && inst && typeof inst === 'object') {
                aliasExplicitMap.set(inst, hasExplicitTz);
              }
              return inst;
            }
          });
          try {
            Object.defineProperty(origAliasDTF.prototype, 'constructor', {
              value: proxyAliasDTF,
              writable: true,
              enumerable: false,
              configurable: true
            });
          } catch(e) { void 0; /* page-context stealth isolation */ }
          registerNative(proxyAliasDTF, 'DateTimeFormat', origAliasDTF);
          registerNative(origAliasDTF, 'DateTimeFormat', origAliasDTF);
          Intl.DateTimeFormat = proxyAliasDTF;

          var origAliasResolved = origAliasDTF.prototype.resolvedOptions;
          var proxyAliasResolved = new Proxy(origAliasResolved, {
            apply: function(target, thisArg, args) {
              var res;
              try {
                res = target.apply(thisArg, args);
              } catch (dtfErr) {
                throw stripExtStack(dtfErr);
              }
              if (res && (!aliasExplicitMap || !aliasExplicitMap.get(thisArg)) && res.timeZone === currentNativeTz) {
                res.timeZone = targetTz;
              }
              return res;
            }
          });
          origAliasDTF.prototype.resolvedOptions = proxyAliasResolved;
          registerNative(proxyAliasResolved, 'resolvedOptions', origAliasResolved);
          registerNative(origAliasResolved, 'resolvedOptions');
        } catch(e) { void 0; /* page-context stealth isolation */ }
      } else if (!nativeTzMatched) {
      try {
        var getTzOffset = function(date, tz) {
          try {
            var formatter = new Intl.DateTimeFormat('en-US', {
              timeZone: tz,
              year: 'numeric', month: 'numeric', day: 'numeric',
              hour: 'numeric', minute: 'numeric', second: 'numeric',
              hour12: false, hourCycle: 'h23'
            });
            var parts = formatter.formatToParts(date);
            var map = {};
            for (var pIdx = 0; pIdx < parts.length; pIdx++) map[parts[pIdx].type] = parseInt(parts[pIdx].value, 10);
            var tzHour = map.hour === 24 ? 0 : map.hour;
            var tzDate = Date.UTC(map.year, map.month - 1, map.day, tzHour, map.minute, map.second);
            var utcDate = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds());
            return Math.round((utcDate - tzDate) / 60000);
          } catch(e) {
            return 0;
          }
        };

        var origGetTimezoneOffset = Date.prototype.getTimezoneOffset;
        var proxyGetTimezoneOffset = new Proxy(origGetTimezoneOffset, {
          apply: function(target, thisArg, args) {
            if (thisArg instanceof Date && !isNaN(thisArg.getTime())) {
              return getTzOffset(thisArg, targetTz);
            }
            return target.apply(thisArg, args);
          }
        });
        Date.prototype.getTimezoneOffset = proxyGetTimezoneOffset;
        registerNative(proxyGetTimezoneOffset, 'getTimezoneOffset');
        registerNative(origGetTimezoneOffset, 'getTimezoneOffset');

        var explicitTzMap = typeof WeakMap !== 'undefined' ? new WeakMap() : null;
        var origDTF = Intl.DateTimeFormat;
        var ProxyDTF = new Proxy(origDTF, {
          apply: function(target, thisArg, args) {
            var locales = args[0];
            var options = args[1];
            var hasExplicitTz = options && options.timeZone;
            var opts = Object.assign({}, options);
            if (!opts.timeZone) {
              opts.timeZone = targetTz;
            }
            var inst = Reflect.apply(target, thisArg, [locales, opts]);
            if (explicitTzMap && inst && typeof inst === 'object') {
              explicitTzMap.set(inst, !!hasExplicitTz);
            }
            return inst;
          },
          construct: function(target, args, newTarget) {
            var locales = args[0];
            var options = args[1];
            var hasExplicitTz = options && options.timeZone;
            var opts = Object.assign({}, options);
            if (!opts.timeZone) {
              opts.timeZone = targetTz;
            }
            var inst = Reflect.construct(target, [locales, opts], newTarget === ProxyDTF ? target : newTarget);
            if (explicitTzMap && inst && typeof inst === 'object') {
              explicitTzMap.set(inst, !!hasExplicitTz);
            }
            return inst;
          }
        });
        try {
          Object.defineProperty(origDTF.prototype, 'constructor', {
            value: ProxyDTF,
            writable: true,
            enumerable: false,
            configurable: true
          });
        } catch(e) { void 0; /* page-context stealth isolation */ }
        registerNative(ProxyDTF, 'DateTimeFormat', origDTF);
        registerNative(origDTF, 'DateTimeFormat', origDTF);
        Intl.DateTimeFormat = ProxyDTF;

        var origResolved = origDTF.prototype.resolvedOptions;
        var proxyResolved = new Proxy(origResolved, {
          apply: function(target, thisArg, args) {
            var res;
            try {
              res = target.apply(thisArg, args);
            } catch (dtfErr) {
              throw stripExtStack(dtfErr);
            }
            if (res && (!explicitTzMap || !explicitTzMap.get(thisArg))) {
              res.timeZone = targetTz;
            }
            return res;
          }
        });
        origDTF.prototype.resolvedOptions = proxyResolved;
        registerNative(proxyResolved, 'resolvedOptions');
        registerNative(origResolved, 'resolvedOptions');

        var formatTzDate = function(date, mode) {
          try {
            var dtf = new Intl.DateTimeFormat('en-US', {
              timeZone: targetTz,
              weekday: 'short', month: 'short', day: '2-digit', year: 'numeric',
              hour: '2-digit', minute: '2-digit', second: '2-digit',
              hour12: false, hourCycle: 'h23', timeZoneName: 'long'
            });
            var parts = {};
            var pList = dtf.formatToParts(date);
            for (var pi = 0; pi < pList.length; pi++) parts[pList[pi].type] = pList[pi].value;
            if (parts.hour === '24') parts.hour = '00';

            var offMin = getTzOffset(date, targetTz);
            var sign = offMin <= 0 ? '+' : '-';
            var absOff = Math.abs(offMin);
            var offH = ('0' + Math.floor(absOff / 60)).slice(-2);
            var offM = ('0' + (absOff % 60)).slice(-2);
            var offStr = 'GMT' + sign + offH + offM;

            if (mode === 'date') {
              return parts.weekday + ' ' + parts.month + ' ' + parts.day + ' ' + parts.year;
            }
            if (mode === 'time') {
              return parts.hour + ':' + parts.minute + ':' + parts.second + ' ' + offStr + ' (' + (parts.timeZoneName || targetTz) + ')';
            }
            return parts.weekday + ' ' + parts.month + ' ' + parts.day + ' ' + parts.year + ' ' + parts.hour + ':' + parts.minute + ':' + parts.second + ' ' + offStr + ' (' + (parts.timeZoneName || targetTz) + ')';
          } catch(e) {
            return null;
          }
        };

        var origDateToString = Date.prototype.toString;
        var proxyDateToString = new Proxy(origDateToString, {
          apply: function(target, thisArg, args) {
            if (thisArg instanceof Date && !isNaN(thisArg.getTime())) {
              var formatted = formatTzDate(thisArg, 'full');
              if (formatted) return formatted;
            }
            return target.apply(thisArg, args);
          }
        });
        Date.prototype.toString = proxyDateToString;
        registerNative(proxyDateToString, 'toString');
        registerNative(origDateToString, 'toString');

        var origDateToTimeString = Date.prototype.toTimeString;
        var proxyDateToTimeString = new Proxy(origDateToTimeString, {
          apply: function(target, thisArg, args) {
            if (thisArg instanceof Date && !isNaN(thisArg.getTime())) {
              var formatted = formatTzDate(thisArg, 'time');
              if (formatted) return formatted;
            }
            return target.apply(thisArg, args);
          }
        });
        Date.prototype.toTimeString = proxyDateToTimeString;
        registerNative(proxyDateToTimeString, 'toTimeString');
        registerNative(origDateToTimeString, 'toTimeString');

        var origDateToDateString = Date.prototype.toDateString;
        var proxyDateToDateString = new Proxy(origDateToDateString, {
          apply: function(target, thisArg, args) {
            if (thisArg instanceof Date && !isNaN(thisArg.getTime())) {
              var formatted = formatTzDate(thisArg, 'date');
              if (formatted) return formatted;
            }
            return target.apply(thisArg, args);
          }
        });
        Date.prototype.toDateString = proxyDateToDateString;
        registerNative(proxyDateToDateString, 'toDateString');
        registerNative(origDateToDateString, 'toDateString');

        var hookDateLocale = function(prop) {
          var orig = Date.prototype[prop];
          if (!orig) return;
          var proxy = new Proxy(orig, {
            apply: function(target, thisArg, args) {
              if (thisArg instanceof Date && !isNaN(thisArg.getTime())) {
                var locales = args[0];
                var options = Object.assign({}, args[1]);
                if (!options.timeZone) {
                  options.timeZone = targetTz;
                }
                return target.call(thisArg, locales, options);
              }
              return target.apply(thisArg, args);
            }
          });
          Date.prototype[prop] = proxy;
          registerNative(proxy, prop);
          registerNative(orig, prop);
        };
        hookDateLocale('toLocaleString');
        hookDateLocale('toLocaleDateString');
        hookDateLocale('toLocaleTimeString');
      } catch(e) { void 0; /* page-context stealth isolation */ }
      }
    }
`;
}
