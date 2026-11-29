import type { StealthScriptContext } from './launcher-shared.js';

/**
 * Generates synchronous cross-realm iframe & window.frames stealth propagation hooks.
 */
export function buildStealthIframeRealmSection(ctx: StealthScriptContext): string {
  const {
    hardwareConcurrency,
    deviceMemory,
    platformStr,
    maxTouchPoints,
    languagesList,
    isCamoufox,
    canvasMode,
    webglMode,
    audioMode,
    gpuVendor,
    gpuRenderer,
  } = ctx;

  return `
  // Synchronous Cross-Realm <iframe> Hooking & Comprehensive Stealth Propagation
  try {
    var patchedWindows = typeof WeakSet !== 'undefined' ? new WeakSet() : null;
    var patchedFramesRealms = typeof WeakSet !== 'undefined' ? new WeakSet() : null;
    var patchRealm = function(targetWin, depth) {
      if (!targetWin || (patchedWindows && patchedWindows.has(targetWin))) return;
      if (depth && depth > 4) return;
      var nextDepth = (depth || 0) + 1;
      try {
        if (patchedWindows) patchedWindows.add(targetWin);

        // 1. Function.prototype.toString native masking for targetWin
        if (targetWin.Function && targetWin.Function.prototype) {
          var frameOrigToString = targetWin.Function.prototype.toString;
          var frameProxyToString = new Proxy(frameOrigToString, {
            apply: function(target, thisArg, argumentsList) {
              if (thisArg === frameOrigToString || thisArg === frameProxyToString) {
                return 'function toString() { [native code] }';
              }
              var found = lookupNativeName(thisArg);
              if (found !== undefined) {
                return 'function ' + found + '() { [native code] }';
              }
              try {
                return target.apply(thisArg, argumentsList);
              } catch (err) {
                throw stripExtStack(err);
              }
            }
          });
          targetWin.Function.prototype.toString = frameProxyToString;
          registerNative(frameProxyToString, 'toString');
        }

        // 2. Navigator.prototype spoofing in targetWin
        if (targetWin.Navigator && targetWin.Navigator.prototype) {
          var tNavProto = targetWin.Navigator.prototype;
          function tNavValuesMatch(actual, expected) {
            if (Array.isArray(expected) && Array.isArray(actual)) {
              if (actual.length !== expected.length) return false;
              for (var li = 0; li < expected.length; li++) {
                if (actual[li] !== expected[li]) return false;
              }
              return true;
            }
            return actual === expected;
          }
          function spoofTargetNav(prop, val) {
            try {
              var desc = Object.getOwnPropertyDescriptor(tNavProto, prop);
              if (
                targetWin.navigator &&
                !Object.prototype.hasOwnProperty.call(targetWin.navigator, prop) &&
                desc &&
                typeof desc.get === 'function' &&
                String(desc.get).indexOf('[native code]') !== -1
              ) {
                try {
                  if (tNavValuesMatch(desc.get.call(targetWin.navigator), val)) {
                    return;
                  }
                } catch(e) { void 0; /* page-context stealth isolation */ }
              }
              if (targetWin.navigator && Object.prototype.hasOwnProperty.call(targetWin.navigator, prop)) {
                try { delete targetWin.navigator[prop]; } catch(e) { void 0; /* page-context stealth isolation */ }
              }
              var dummy = { get [prop]() { return val; } };
              var fallback = Object.getOwnPropertyDescriptor(dummy, prop).get;
              var targetGetter = (desc && desc.get && desc.get.name === 'get ' + prop) ? desc.get : fallback;
              var proxy = new Proxy(targetGetter, {
                apply: function(target, thisArg, args) {
                  if (desc && typeof desc.get === 'function') {
                    try {
                      desc.get.apply(thisArg, args);
                    } catch (navErr) {
                      throw stripExtStack(navErr);
                    }
                  } else if (!thisArg || !(thisArg instanceof targetWin.Navigator)) {
                    throw new TypeError("Failed to execute '" + prop + "' on 'Navigator': Illegal invocation");
                  }
                  if (!thisArg || !(thisArg instanceof targetWin.Navigator)) {
                    throw new TypeError("Failed to execute '" + prop + "' on 'Navigator': Illegal invocation");
                  }
                  return val;
                }
              });
              Object.defineProperty(tNavProto, prop, {
                get: proxy,
                enumerable: desc ? desc.enumerable : true,
                configurable: desc ? desc.configurable : true
              });
              registerNative(proxy, 'get ' + prop, targetGetter);
              if (desc && typeof desc.get === 'function') registerNative(desc.get, 'get ' + prop);
            } catch(e) { void 0; /* page-context stealth isolation */ }
          }
          var origTWbDesc = Object.getOwnPropertyDescriptor(tNavProto, 'webdriver');
          var tWbClean = Boolean(
            targetWin.navigator &&
            targetWin.navigator.webdriver === false &&
            !Object.prototype.hasOwnProperty.call(targetWin.navigator, 'webdriver') &&
            origTWbDesc &&
            origTWbDesc.get &&
            origTWbDesc.get.name === 'get webdriver' &&
            String(origTWbDesc.get).indexOf('[native code]') !== -1
          );
          if (!tWbClean) {
            spoofTargetNav('webdriver', false);
          }
          spoofTargetNav('hardwareConcurrency', ${hardwareConcurrency});
          spoofTargetNav('deviceMemory', ${deviceMemory});
          spoofTargetNav('platform', ${JSON.stringify(platformStr)});
          spoofTargetNav('maxTouchPoints', ${maxTouchPoints});
          spoofTargetNav('language', ${JSON.stringify(languagesList[0] || 'en-US')});
          spoofTargetNav('languages', Object.freeze(${JSON.stringify(languagesList)}));

          // userAgentData in targetWin
          if (!${isCamoufox}) {
            try {
              var tUaProto = (typeof targetWin.NavigatorUAData !== 'undefined' && targetWin.NavigatorUAData.prototype)
                ? targetWin.NavigatorUAData.prototype
                : null;
              var tOrigBrandsDesc = tUaProto ? Object.getOwnPropertyDescriptor(tUaProto, 'brands') : null;
              var tOrigMobileDesc = tUaProto ? Object.getOwnPropertyDescriptor(tUaProto, 'mobile') : null;
              var tOrigPlatformDesc = tUaProto ? Object.getOwnPropertyDescriptor(tUaProto, 'platform') : null;
              var tOrigGetHEV = tUaProto && typeof tUaProto.getHighEntropyValues === 'function' ? tUaProto.getHighEntropyValues : null;
              var tOrigToJSON = tUaProto && typeof tUaProto.toJSON === 'function' ? tUaProto.toJSON : null;

              var dummyT = {
                get brands() { return defaultBrands; },
                get mobile() { return chMobile; },
                get platform() { return chPlatform; }
              };
              var fallbackTBrands = Object.getOwnPropertyDescriptor(dummyT, 'brands').get;
              var fallbackTMobile = Object.getOwnPropertyDescriptor(dummyT, 'mobile').get;
              var fallbackTPlatform = Object.getOwnPropertyDescriptor(dummyT, 'platform').get;
              var checkTUaThis = function(thisArg, origFn, kind, label) {
                if (typeof origFn === 'function') {
                  origFn.call(thisArg);
                  return;
                }
                if (typeof targetWin.NavigatorUAData !== 'undefined' && (!thisArg || !(thisArg instanceof targetWin.NavigatorUAData))) {
                  throw new TypeError("Failed to " + kind + " '" + label + "' on 'NavigatorUAData': Illegal invocation");
                }
              };
              var baseTBrands = (tOrigBrandsDesc && typeof tOrigBrandsDesc.get === 'function') ? tOrigBrandsDesc.get : fallbackTBrands;
              var getTBrands = new Proxy(baseTBrands, {
                apply: function(target, thisArg, args) {
                  checkTUaThis(thisArg, tOrigBrandsDesc && tOrigBrandsDesc.get, 'read the', 'brands');
                  return defaultBrands;
                }
              });
              var baseTMobile = (tOrigMobileDesc && typeof tOrigMobileDesc.get === 'function') ? tOrigMobileDesc.get : fallbackTMobile;
              var getTMobile = new Proxy(baseTMobile, {
                apply: function(target, thisArg, args) {
                  checkTUaThis(thisArg, tOrigMobileDesc && tOrigMobileDesc.get, 'read the', 'mobile');
                  return chMobile;
                }
              });
              var baseTPlatform = (tOrigPlatformDesc && typeof tOrigPlatformDesc.get === 'function') ? tOrigPlatformDesc.get : fallbackTPlatform;
              var getTPlatform = new Proxy(baseTPlatform, {
                apply: function(target, thisArg, args) {
                  checkTUaThis(thisArg, tOrigPlatformDesc && tOrigPlatformDesc.get, 'read the', 'platform');
                  return chPlatform;
                }
              });
              var fallbackTHev = function getHighEntropyValues() {};
              var getTHighEntropy = new Proxy(tOrigGetHEV || fallbackTHev, {
                apply: function(target, thisArg, args) {
                  var hints = args[0];
                  try {
                    if (tOrigGetHEV) {
                      var nativeCheck = tOrigGetHEV.apply(thisArg, [hints]);
                      if (nativeCheck && typeof nativeCheck.catch === 'function') nativeCheck.catch(function() {});
                    } else if (typeof targetWin.NavigatorUAData !== 'undefined' && (!thisArg || !(thisArg instanceof targetWin.NavigatorUAData))) {
                      throw new TypeError("Failed to execute 'getHighEntropyValues' on 'NavigatorUAData': Illegal invocation");
                    }
                  } catch (hevErr) {
                    return Promise.reject(hevErr);
                  }
                  var res = { brands: defaultBrands, mobile: chMobile, platform: chPlatform };
                  if (!Array.isArray(hints)) return Promise.resolve(res);
                  for (var hi = 0; hi < hints.length; hi++) {
                    if (hints[hi] === 'architecture') res.architecture = chArch;
                    if (hints[hi] === 'bitness') res.bitness = chBitness;
                    if (hints[hi] === 'model') res.model = chModel;
                    if (hints[hi] === 'platformVersion') res.platformVersion = chPlatformVersion;
                    if (hints[hi] === 'uaFullVersion') res.uaFullVersion = chromeFullVer;
                    if (hints[hi] === 'fullVersionList') res.fullVersionList = defaultFullVersionList;
                    if (hints[hi] === 'formFactors') res.formFactors = [isMobileDevice ? 'Mobile' : 'Desktop'];
                    if (hints[hi] === 'wow64') res.wow64 = false;
                  }
                  return Promise.resolve(res);
                }
              });
              var fallbackTToJSON = function toJSON() {};
              var tToJSON = new Proxy(tOrigToJSON || fallbackTToJSON, {
                apply: function(target, thisArg, args) {
                  checkTUaThis(thisArg, tOrigToJSON, 'execute', 'toJSON');
                  return { brands: defaultBrands, mobile: chMobile, platform: chPlatform };
                }
              });

              var tUaDesc = Object.getOwnPropertyDescriptor(tNavProto, 'userAgentData');
              var tUaDataObj = null;
              if (tUaDesc && typeof tUaDesc.get === 'function' && targetWin.navigator) {
                try { tUaDataObj = tUaDesc.get.call(targetWin.navigator); } catch(e) { tUaDataObj = null; }
              }
              var tUadMatches = false;
              try {
                if (
                  tUaDesc &&
                  typeof tUaDesc.get === 'function' &&
                  String(tUaDesc.get).indexOf('[native code]') !== -1 &&
                  tUaDataObj &&
                  targetWin.navigator &&
                  !Object.prototype.hasOwnProperty.call(targetWin.navigator, 'userAgentData') &&
                  tUaDataObj.mobile === chMobile &&
                  tUaDataObj.platform === chPlatform &&
                  Array.isArray(tUaDataObj.brands) &&
                  tUaDataObj.brands.length === defaultBrands.length
                ) {
                  tUadMatches = true;
                  for (var tbi = 0; tbi < defaultBrands.length; tbi++) {
                    if (
                      !tUaDataObj.brands[tbi] ||
                      tUaDataObj.brands[tbi].brand !== defaultBrands[tbi].brand ||
                      String(tUaDataObj.brands[tbi].version) !== String(defaultBrands[tbi].version)
                    ) {
                      tUadMatches = false;
                      break;
                    }
                  }
                }
              } catch(e) { tUadMatches = false; }
              if (!tUadMatches) {
              if (tUaProto) {
                Object.defineProperties(tUaProto, {
                  brands: { get: getTBrands, enumerable: true, configurable: true },
                  mobile: { get: getTMobile, enumerable: true, configurable: true },
                  platform: { get: getTPlatform, enumerable: true, configurable: true },
                  getHighEntropyValues: { value: getTHighEntropy, enumerable: true, configurable: true, writable: true },
                  toJSON: { value: tToJSON, enumerable: true, configurable: true, writable: true },
                });
                if (typeof Symbol !== 'undefined' && Symbol.toStringTag) {
                  try { Object.defineProperty(tUaProto, Symbol.toStringTag, { value: 'NavigatorUAData', configurable: true }); } catch(e) { void 0; /* page-context stealth isolation */ }
                }
                if (!tUaDataObj) tUaDataObj = Object.create(tUaProto);
              } else if (!tUaDataObj) {
                tUaDataObj = {};
                Object.defineProperties(tUaDataObj, {
                  brands: { get: getTBrands, enumerable: true, configurable: true },
                  mobile: { get: getTMobile, enumerable: true, configurable: true },
                  platform: { get: getTPlatform, enumerable: true, configurable: true },
                  getHighEntropyValues: { value: getTHighEntropy, enumerable: true, configurable: true, writable: true },
                  toJSON: { value: tToJSON, enumerable: true, configurable: true, writable: true },
                });
                if (typeof Symbol !== 'undefined' && Symbol.toStringTag) {
                  try { Object.defineProperty(tUaDataObj, Symbol.toStringTag, { value: 'NavigatorUAData', configurable: true }); } catch(e) { void 0; /* page-context stealth isolation */ }
                }
              }
              registerNative(getTBrands, 'get brands', baseTBrands);
              registerNative(getTMobile, 'get mobile', baseTMobile);
              registerNative(getTPlatform, 'get platform', baseTPlatform);
              registerNative(getTHighEntropy, 'getHighEntropyValues', tOrigGetHEV);
              registerNative(tToJSON, 'toJSON', tOrigToJSON);
              if (tOrigBrandsDesc && tOrigBrandsDesc.get) registerNative(tOrigBrandsDesc.get, 'get brands');
              if (tOrigMobileDesc && tOrigMobileDesc.get) registerNative(tOrigMobileDesc.get, 'get mobile');
              if (tOrigPlatformDesc && tOrigPlatformDesc.get) registerNative(tOrigPlatformDesc.get, 'get platform');
              if (tOrigGetHEV) registerNative(tOrigGetHEV, 'getHighEntropyValues');
              if (tOrigToJSON) registerNative(tOrigToJSON, 'toJSON');

              var dummyNavUa = { get userAgentData() { return tUaDataObj; } };
              var fallbackNavUa = Object.getOwnPropertyDescriptor(dummyNavUa, 'userAgentData').get;
              var targetNavUa = (tUaDesc && tUaDesc.get && tUaDesc.get.name === 'get userAgentData') ? tUaDesc.get : fallbackNavUa;
              var proxyNavUa = new Proxy(targetNavUa, {
                apply: function(target, thisArg, args) {
                  if (tUaDesc && typeof tUaDesc.get === 'function') {
                    try {
                      tUaDesc.get.apply(thisArg, args);
                    } catch (uaErr) {
                      throw stripExtStack(uaErr);
                    }
                  } else if (!thisArg || !(thisArg instanceof targetWin.Navigator)) {
                    throw new TypeError("Failed to execute 'userAgentData' on 'Navigator': Illegal invocation");
                  }
                  if (!thisArg || !(thisArg instanceof targetWin.Navigator)) {
                    throw new TypeError("Failed to execute 'userAgentData' on 'Navigator': Illegal invocation");
                  }
                  return tUaDataObj;
                }
              });
              Object.defineProperty(tNavProto, 'userAgentData', {
                get: proxyNavUa,
                enumerable: tUaDesc ? tUaDesc.enumerable : true,
                configurable: tUaDesc ? tUaDesc.configurable : true
              });
              registerNative(proxyNavUa, 'get userAgentData', targetNavUa);
              if (tUaDesc && typeof tUaDesc.get === 'function') registerNative(tUaDesc.get, 'get userAgentData');
              }
            } catch(e) { void 0; /* page-context stealth isolation */ }
          }
        }

        // 3. Canvas Noise in targetWin
        if (${canvasMode !== 'off' && canvasMode !== 'real'}) {
          try {
            if (targetWin.HTMLCanvasElement && targetWin.HTMLCanvasElement.prototype) {
              var tOrigToDataURL = targetWin.HTMLCanvasElement.prototype.toDataURL;
              var tOrigToBlob = targetWin.HTMLCanvasElement.prototype.toBlob;
              var tOrigGetImageData = targetWin.CanvasRenderingContext2D ? targetWin.CanvasRenderingContext2D.prototype.getImageData : null;
              var tOrigPutImageData = targetWin.CanvasRenderingContext2D ? targetWin.CanvasRenderingContext2D.prototype.putImageData : null;

              if (tOrigToDataURL && tOrigGetImageData && tOrigPutImageData) {
                var tProxyToDataURL = new Proxy(tOrigToDataURL, {
                  apply: function(target, thisArg, args) {
                    try {
                      if (thisArg.width > 8 && thisArg.height > 8) {
                        var clone = targetWin.document.createElement('canvas');
                        clone.width = thisArg.width;
                        clone.height = thisArg.height;
                        var ctx = clone.getContext('2d');
                        if (ctx) {
                          ctx.drawImage(thisArg, 0, 0);
                          var imgData = tOrigGetImageData.call(ctx, 0, 0, clone.width, clone.height);
                          applyNoiseToImageData(imgData, 0, 0, clone.width, clone.height);
                          tOrigPutImageData.call(ctx, imgData, 0, 0);
                          return target.apply(clone, args);
                        }
                      }
                    } catch(e) { void 0; /* page-context stealth isolation */ }
                    return target.apply(thisArg, args);
                  }
                });
                targetWin.HTMLCanvasElement.prototype.toDataURL = tProxyToDataURL;
                registerNative(tProxyToDataURL, 'toDataURL');
                registerNative(tOrigToDataURL, 'toDataURL');
              }

              if (tOrigToBlob && tOrigGetImageData && tOrigPutImageData) {
                var tProxyToBlob = new Proxy(tOrigToBlob, {
                  apply: function(target, thisArg, args) {
                    try {
                      if (thisArg.width > 8 && thisArg.height > 8) {
                        var clone = targetWin.document.createElement('canvas');
                        clone.width = thisArg.width;
                        clone.height = thisArg.height;
                        var ctx = clone.getContext('2d');
                        if (ctx) {
                          ctx.drawImage(thisArg, 0, 0);
                          var imgData = tOrigGetImageData.call(ctx, 0, 0, clone.width, clone.height);
                          applyNoiseToImageData(imgData, 0, 0, clone.width, clone.height);
                          tOrigPutImageData.call(ctx, imgData, 0, 0);
                          return target.apply(clone, args);
                        }
                      }
                    } catch(e) { void 0; /* page-context stealth isolation */ }
                    return target.apply(thisArg, args);
                  }
                });
                targetWin.HTMLCanvasElement.prototype.toBlob = tProxyToBlob;
                registerNative(tProxyToBlob, 'toBlob');
                registerNative(tOrigToBlob, 'toBlob');
              }
            }
            if (targetWin.CanvasRenderingContext2D && targetWin.CanvasRenderingContext2D.prototype) {
              var tOrigGetID = targetWin.CanvasRenderingContext2D.prototype.getImageData;
              if (tOrigGetID) {
                var tProxyGetID = new Proxy(tOrigGetID, {
                  apply: function(target, thisArg, args) {
                    var imgData = target.apply(thisArg, args);
                    try {
                      var sx = Number(args[0]) || 0;
                      var sy = Number(args[1]) || 0;
                      var cw = (thisArg && thisArg.canvas) ? thisArg.canvas.width : imgData.width;
                      var ch = (thisArg && thisArg.canvas) ? thisArg.canvas.height : imgData.height;
                      applyNoiseToImageData(imgData, sx, sy, cw, ch);
                    } catch(e) { void 0; /* page-context stealth isolation */ }
                    return imgData;
                  }
                });
                targetWin.CanvasRenderingContext2D.prototype.getImageData = tProxyGetID;
                registerNative(tProxyGetID, 'getImageData');
                registerNative(tOrigGetID, 'getImageData');
              }
            }
          } catch(e) { void 0; /* page-context stealth isolation */ }
        }

        // 4. WebGL in targetWin
        if (${webglMode !== 'off' && webglMode !== 'real'} && (${gpuVendor || gpuRenderer ? 'true' : 'false'})) {
          try {
            function spoofTargetWebGL(glProto) {
              if (!glProto || !glProto.getParameter) return;
              var origGP = glProto.getParameter;
              var proxyGP = new Proxy(origGP, {
                apply: function(target, thisArg, args) {
                  var param = args[0];
                  var pGpuVendor = ${JSON.stringify(gpuVendor)};
                  var pGpuRenderer = ${JSON.stringify(gpuRenderer)};
                    if (pGpuVendor && param === 37445) return pGpuVendor;
                    if (pGpuRenderer && param === 37446) return pGpuRenderer;
                    if (param === 7936) return 'WebKit';
                    if (param === 7937) return 'WebKit WebGL';
                    if (param === 3379) return glLimitsCfg.maxTextureSize;
                    if (param === 34024) return glLimitsCfg.maxRenderbufferSize;
                    if (param === 36347) return glLimitsCfg.maxVertexUniformVectors;
                    if (param === 36348) return glLimitsCfg.maxVaryingVectors;
                    if (param === 34921) return glLimitsCfg.maxVertexAttribs;
                    return target.apply(thisArg, args);
                  }
                });
                glProto.getParameter = proxyGP;
                registerNative(proxyGP, 'getParameter');
                registerNative(origGP, 'getParameter');
              }
              if (targetWin.WebGLRenderingContext) spoofTargetWebGL(targetWin.WebGLRenderingContext.prototype);
              if (targetWin.WebGL2RenderingContext) spoofTargetWebGL(targetWin.WebGL2RenderingContext.prototype);
            } catch(e) { void 0; /* page-context stealth isolation */ }
          }

          applyFontMasking(targetWin);
          spoofScreen(
            targetWin,
            targetScreenW,
            targetScreenH,
            targetDprVal,
            isMobileDevice ? 0 : 40,
            isMobileDevice ? 'portrait-primary' : (targetScreenW >= targetScreenH ? 'landscape-primary' : 'portrait-primary'),
            targetColorD
          );
          applyEnvironmentDeviceHooks(targetWin);

        // 5. Date, Timezone & Intl in targetWin
        if (!mahiTzApplied && targetTz) {
          var tNativeTzMatched = isTzAlreadyNative(targetTz);
          var tCurrentNativeTz = '';
          try {
            if (targetWin.Intl && targetWin.Intl.DateTimeFormat) {
              tCurrentNativeTz = new targetWin.Intl.DateTimeFormat().resolvedOptions().timeZone || '';
            }
          } catch(e) { tCurrentNativeTz = ''; }
          if (tNativeTzMatched && tCurrentNativeTz && tCurrentNativeTz !== targetTz && targetWin.Intl && targetWin.Intl.DateTimeFormat) {
            try {
              var tAliasMap = typeof WeakMap !== 'undefined' ? new WeakMap() : null;
              var tOrigAliasDTF = targetWin.Intl.DateTimeFormat;
              var tProxyAliasDTF = new Proxy(tOrigAliasDTF, {
                apply: function(target, thisArg, args) {
                  var opts = args[1];
                  var inst = Reflect.apply(target, thisArg, args);
                  if (tAliasMap && inst && typeof inst === 'object') tAliasMap.set(inst, Boolean(opts && opts.timeZone));
                  return inst;
                },
                construct: function(target, args, newTarget) {
                  var opts = args[1];
                  var inst = Reflect.construct(target, args, newTarget === tProxyAliasDTF ? target : newTarget);
                  if (tAliasMap && inst && typeof inst === 'object') tAliasMap.set(inst, Boolean(opts && opts.timeZone));
                  return inst;
                }
              });
              try {
                Object.defineProperty(tOrigAliasDTF.prototype, 'constructor', { value: tProxyAliasDTF, writable: true, enumerable: false, configurable: true });
              } catch(e) { void 0; /* page-context stealth isolation */ }
              registerNative(tProxyAliasDTF, 'DateTimeFormat', tOrigAliasDTF);
              registerNative(tOrigAliasDTF, 'DateTimeFormat', tOrigAliasDTF);
              targetWin.Intl.DateTimeFormat = tProxyAliasDTF;
              var tOrigAliasRes = tOrigAliasDTF.prototype.resolvedOptions;
              var tProxyAliasRes = new Proxy(tOrigAliasRes, {
                apply: function(target, thisArg, args) {
                  var res;
                  try {
                    res = target.apply(thisArg, args);
                  } catch (dtfErr) {
                    throw stripExtStack(dtfErr);
                  }
                  if (res && (!tAliasMap || !tAliasMap.get(thisArg)) && res.timeZone === tCurrentNativeTz) {
                    res.timeZone = targetTz;
                  }
                  return res;
                }
              });
              tOrigAliasDTF.prototype.resolvedOptions = tProxyAliasRes;
              registerNative(tProxyAliasRes, 'resolvedOptions', tOrigAliasRes);
              registerNative(tOrigAliasRes, 'resolvedOptions');
            } catch(e) { void 0; /* page-context stealth isolation */ }
          } else if (!tNativeTzMatched && targetWin.Date && targetWin.Date.prototype) {
          try {
            var origDateTz = targetWin.Date.prototype.getTimezoneOffset;
            var proxyDateTz = new Proxy(origDateTz, {
              apply: function(target, thisArg, args) {
                if (thisArg instanceof targetWin.Date && !isNaN(thisArg.getTime())) {
                  return getTzOffset(thisArg, targetTz);
                }
                return target.apply(thisArg, args);
              }
            });
            targetWin.Date.prototype.getTimezoneOffset = proxyDateTz;
            registerNative(proxyDateTz, 'getTimezoneOffset');
          } catch(e) { void 0; /* page-context stealth isolation */ }
          }
        }

        // 5b. AudioBuffer & AudioWorklet jitter propagation in targetWin
        if (${audioMode !== 'off' && audioMode !== 'real'} && targetWin.AudioBuffer && targetWin.AudioBuffer.prototype) {
          try {
            var tPerturbedBufs = typeof WeakSet !== 'undefined' ? new WeakSet() : null;
            var tAudioRng = createMulberry32(pSeed ^ 0x41554449);
            var tAudioSign = tAudioRng() < 0.5 ? -1 : 1;
            var tAudioGainEps = tAudioSign * (2e-7 + Math.floor(tAudioRng() * 8) * 1e-7);
            var tOrigGetChannelData = targetWin.AudioBuffer.prototype.getChannelData;
            if (tOrigGetChannelData) {
              var tProxyGetChannelData = new Proxy(tOrigGetChannelData, {
                apply: function(target, thisArg, args) {
                  var buf = target.apply(thisArg, args);
                  if (tPerturbedBufs && !tPerturbedBufs.has(buf)) {
                    tPerturbedBufs.add(buf);
                    if (buf && buf.length > 0) {
                      var minV = buf[0];
                      var maxV = buf[0];
                      for (var si = 1; si < buf.length; si++) {
                        var sv = buf[si];
                        if (sv < minV) minV = sv;
                        else if (sv > maxV) maxV = sv;
                        if ((maxV - minV) >= 1e-7) break;
                      }
                      if ((maxV - minV) >= 1e-7) {
                        var gain = 1 + tAudioGainEps;
                        for (var i = 0; i < buf.length; i++) {
                          buf[i] = buf[i] * gain;
                        }
                      }
                    }
                  }
                  return buf;
                }
              });
              targetWin.AudioBuffer.prototype.getChannelData = tProxyGetChannelData;
              registerNative(tProxyGetChannelData, 'getChannelData', tOrigGetChannelData);
              registerNative(tOrigGetChannelData, 'getChannelData');
            }
          } catch(e) { void 0; /* page-context stealth isolation */ }
        }

        // 5. frames in targetWin
        if (targetWin && (!patchedFramesRealms || !patchedFramesRealms.has(targetWin))) {
          if (patchedFramesRealms) patchedFramesRealms.add(targetWin);
          try {
            var origTWinFramesDesc = Object.getOwnPropertyDescriptor(targetWin, 'frames');
            if (origTWinFramesDesc && origTWinFramesDesc.get) {
              var origGetTWinFrames = origTWinFramesDesc.get;
              var proxyGetTWinFrames = new Proxy(origGetTWinFrames, {
                apply: function(target, thisArg, args) {
                  var framesObj = target.apply(thisArg, args);
                  try {
                    if (framesObj && framesObj.length) {
                      for (var fi = 0; fi < framesObj.length; fi++) {
                        try { patchRealm(framesObj[fi], nextDepth); } catch(e) { void 0; /* page-context stealth isolation */ }
                      }
                    }
                  } catch(e) { void 0; /* page-context stealth isolation */ }
                  return framesObj;
                }
              });
              Object.defineProperty(targetWin, 'frames', {
                get: proxyGetTWinFrames,
                enumerable: origTWinFramesDesc.enumerable,
                configurable: origTWinFramesDesc.configurable
              });
              registerNative(proxyGetTWinFrames, 'get frames');
            }
          } catch(e) { void 0; /* page-context stealth isolation */ }
        }
      } catch(e) { void 0; /* page-context stealth isolation */ }
    };

    var origGetCW = null;
    if (typeof HTMLIFrameElement !== 'undefined' && HTMLIFrameElement.prototype) {
      var origContentWindowDesc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow');
      if (origContentWindowDesc && origContentWindowDesc.get) {
        origGetCW = origContentWindowDesc.get;
        var proxyGetCW = new Proxy(origGetCW, {
          apply: function(target, thisArg, args) {
            var win = target.apply(thisArg, args);
            if (win) patchRealm(win, 1);
            return win;
          }
        });
        Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
          get: proxyGetCW,
          enumerable: origContentWindowDesc.enumerable,
          configurable: origContentWindowDesc.configurable
        });
        registerNative(proxyGetCW, 'get contentWindow', origGetCW);
        registerNative(origGetCW, 'get contentWindow');
      }

      var origContentDocDesc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentDocument');
      if (origContentDocDesc && origContentDocDesc.get) {
        var origGetCD = origContentDocDesc.get;
        var proxyGetCD = new Proxy(origGetCD, {
          apply: function(target, thisArg, args) {
            var doc = target.apply(thisArg, args);
            if (doc && doc.defaultView) patchRealm(doc.defaultView, 1);
            return doc;
          }
        });
        Object.defineProperty(HTMLIFrameElement.prototype, 'contentDocument', {
          get: proxyGetCD,
          enumerable: origContentDocDesc.enumerable,
          configurable: origContentDocDesc.configurable
        });
        registerNative(proxyGetCD, 'get contentDocument', origGetCD);
        registerNative(origGetCD, 'get contentDocument');
      }
    }

    function patchSubtreeIframes(node) {
      if (!node || typeof node !== 'object') return;
      try {
        if (node.tagName === 'IFRAME') {
          var cw = origGetCW ? origGetCW.call(node) : node.contentWindow;
          if (cw) patchRealm(cw, 1);
        }
        if (typeof node.querySelectorAll === 'function') {
          var iframes = node.querySelectorAll('iframe');
          for (var iIdx = 0; iIdx < iframes.length; iIdx++) {
            try {
              var subCw = origGetCW ? origGetCW.call(iframes[iIdx]) : iframes[iIdx].contentWindow;
              if (subCw) patchRealm(subCw, 1);
            } catch(e) { void 0; /* page-context stealth isolation */ }
          }
        }
      } catch(e) { void 0; /* page-context stealth isolation */ }
    }

    // Hook synchronous DOM insertion methods so window[0] / frames[0] immediately after appendChild() is pre-patched
    if (typeof Node !== 'undefined' && Node.prototype) {
      var nodeMethods = ['appendChild', 'insertBefore', 'replaceChild'];
      for (var nmi = 0; nmi < nodeMethods.length; nmi++) {
        (function(methodName) {
          var origFn = Node.prototype[methodName];
          if (typeof origFn === 'function') {
            var proxyFn = new Proxy(origFn, {
              apply: function(target, thisArg, args) {
                var result = target.apply(thisArg, args);
                try { patchSubtreeIframes(args[0]); } catch(e) { void 0; /* page-context stealth isolation */ }
                return result;
              }
            });
            Node.prototype[methodName] = proxyFn;
            registerNative(proxyFn, methodName, origFn);
            registerNative(origFn, methodName);
          }
        })(nodeMethods[nmi]);
      }
    }

    if (typeof Element !== 'undefined' && Element.prototype) {
      var elemMethods = ['append', 'prepend', 'after', 'before'];
      for (var emi = 0; emi < elemMethods.length; emi++) {
        (function(methodName) {
          var origFn = Element.prototype[methodName];
          if (typeof origFn === 'function') {
            var proxyFn = new Proxy(origFn, {
              apply: function(target, thisArg, args) {
                var result = target.apply(thisArg, args);
                try {
                  for (var ai = 0; ai < args.length; ai++) {
                    patchSubtreeIframes(args[ai]);
                  }
                } catch(e) { void 0; /* page-context stealth isolation */ }
                return result;
              }
            });
            Element.prototype[methodName] = proxyFn;
            registerNative(proxyFn, methodName, origFn);
            registerNative(origFn, methodName);
          }
        })(elemMethods[emi]);
      }

      if (typeof Element.prototype.insertAdjacentHTML === 'function') {
        var origAdjHtml = Element.prototype.insertAdjacentHTML;
        var proxyAdjHtml = new Proxy(origAdjHtml, {
          apply: function(target, thisArg, args) {
            var result = target.apply(thisArg, args);
            try {
              patchSubtreeIframes(thisArg);
              if (thisArg && thisArg.parentNode) patchSubtreeIframes(thisArg.parentNode);
            } catch(e) { void 0; /* page-context stealth isolation */ }
            return result;
          }
        });
        Element.prototype.insertAdjacentHTML = proxyAdjHtml;
        registerNative(proxyAdjHtml, 'insertAdjacentHTML', origAdjHtml);
        registerNative(origAdjHtml, 'insertAdjacentHTML');
      }

      var innerHtmlDesc = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
      if (innerHtmlDesc && typeof innerHtmlDesc.set === 'function') {
        var origSetInnerHtml = innerHtmlDesc.set;
        var proxySetInnerHtml = new Proxy(origSetInnerHtml, {
          apply: function(target, thisArg, args) {
            var result = target.apply(thisArg, args);
            try { patchSubtreeIframes(thisArg); } catch(e) { void 0; /* page-context stealth isolation */ }
            return result;
          }
        });
        Object.defineProperty(Element.prototype, 'innerHTML', {
          get: innerHtmlDesc.get,
          set: proxySetInnerHtml,
          enumerable: innerHtmlDesc.enumerable,
          configurable: innerHtmlDesc.configurable
        });
        registerNative(proxySetInnerHtml, 'set innerHTML', origSetInnerHtml);
        registerNative(origSetInnerHtml, 'set innerHTML');
      }
    }

    // Async MutationObserver defense-in-depth for parser-inserted iframes
    if (typeof MutationObserver === 'function' && typeof document !== 'undefined') {
      try {
        var iframeObserver = new MutationObserver(function(mutations) {
          for (var mi = 0; mi < mutations.length; mi++) {
            var added = mutations[mi].addedNodes;
            if (added) {
              for (var ni = 0; ni < added.length; ni++) {
                patchSubtreeIframes(added[ni]);
              }
            }
          }
        });
        var observeRoot = document.documentElement || document;
        if (observeRoot) {
          iframeObserver.observe(observeRoot, { childList: true, subtree: true });
        }
      } catch(e) { void 0; /* page-context stealth isolation */ }
    }

    if (typeof window !== 'undefined' && (!patchedFramesRealms || !patchedFramesRealms.has(window))) {
      if (patchedFramesRealms) patchedFramesRealms.add(window);
      var origFramesDesc = Object.getOwnPropertyDescriptor(window, 'frames');
      if (origFramesDesc && origFramesDesc.get) {
        var origGetFrames = origFramesDesc.get;
        var proxyGetFrames = new Proxy(origGetFrames, {
          apply: function(target, thisArg, args) {
            var framesObj = target.apply(thisArg, args);
            try {
              if (framesObj && framesObj.length) {
                for (var fi = 0; fi < framesObj.length; fi++) {
                  try { patchRealm(framesObj[fi], 1); } catch(e) { void 0; /* page-context stealth isolation */ }
                }
              }
            } catch(e) { void 0; /* page-context stealth isolation */ }
            return framesObj;
          }
        });
        Object.defineProperty(window, 'frames', {
          get: proxyGetFrames,
          enumerable: origFramesDesc.enumerable,
          configurable: origFramesDesc.configurable
        });
        registerNative(proxyGetFrames, 'get frames');
      }
    }
  } catch(e) { void 0; /* page-context stealth isolation */ }
`;
}
