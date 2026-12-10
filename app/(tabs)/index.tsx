import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { BackHandler, Linking, NativeSyntheticEvent, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { WebView, type FileDownload, type WebViewMessageEvent, type WebViewNavigation } from "react-native-webview";
import * as FileSystem from "expo-file-system/legacy";
import { useVideoPlayer, VideoView } from "expo-video";
import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import { LinearGradient } from "expo-linear-gradient";
import { decode, payloadOf } from "../../features/bridge/protocol";
import { SITE_BRIDGE_JS } from "../../features/browser/site-bridge";
import { downloadDirect } from "../../features/offline/downloader";
import { BlobTransferManager } from "../../features/offline/blob-transfer";
import { initialLibraryState, libraryReducer } from "../../features/offline/reducer";
import { offlineRepository } from "../../features/offline/repository";
import type { OfflineVideo, PageReport } from "../../features/offline/types";
import { createRawBundle, saveRawBundleToDownloads, shareRawBundle } from "../../features/offline/raw-export";

const SITE = "https://biomaze.ir/";
const FALLBACK_REPORT_JS = `(function(){try{var r=[],all=[];try{all=performance.getEntriesByType('resource').slice(-250);}catch(e){}var vm=location.pathname.match(/\/video\/([^/?#]+)/i),vid=vm?vm[1]:'',start=0;if(vid){for(var pi=all.length-1;pi>=0;pi--){if(new RegExp('/videos/'+vid+'/playback(?:[?#]|$)','i').test(String(all[pi].name||''))){start=pi;break;}}}all.slice(start).forEach(function(x){var u=String(x.name||'');if(/video|media|blob|m3u8|mpd|fetch|xmlhttprequest/i.test(u+' '+(x.initiatorType||'')))r.push({url:u,initiatorType:x.initiatorType||undefined,size:x.transferSize||undefined,duration:x.duration||undefined});});var ls=[],ss=[],urls=[];r.forEach(function(x){if(/\.(m3u8|mpd)(?:[?#]|$)/i.test(x.url)&&urls.indexOf(x.url)<0&&urls.length<4)urls.push(x.url);});try{for(var i=0;i<localStorage.length;i++)ls.push(localStorage.key(i));}catch(e){}try{for(var j=0;j<sessionStorage.length;j++)ss.push(sessionStorage.key(j));}catch(e){}function send(streams){window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(JSON.stringify({protocolVersion:1,requestId:'report-fallback-'+Date.now(),type:'page.info',payload:{id:'page-'+Date.now(),capturedAt:new Date().toISOString(),url:location.href,title:document.title||'',readyState:document.readyState,referrer:document.referrer||'',media:[],videoLinks:urls.map(function(u){return {url:u,text:'HLS stream'};}),resources:r,streams:streams||[],storage:{indexedDbNames:[],cacheNames:[],localStorageKeys:ls.slice(0,100),sessionStorageKeys:ss.slice(0,100)},bridge:{installed:false,fallback:true,reason:'independent-fallback',methods:['direct-dom','performance-resources','playlist-inspection','native-delivery']}}}));}if(!urls.length){send([]);return;}Promise.all(urls.map(function(u){return fetch(u,{credentials:'include'}).then(function(res){return res.text().then(function(text){return {url:u,status:res.status,contentType:res.headers.get('content-type')||undefined,isMaster:/#EXT-X-STREAM-INF/i.test(text),segmentCount:(text.match(/#EXTINF:/g)||[]).length,encrypted:/#EXT-X-KEY|#EXT-X-SESSION-KEY/i.test(text),preview:text.slice(0,4000)};});}).catch(function(e){return {url:u,error:String(e&&e.message||e)};});})).then(send).catch(function(){send([]);});}catch(e){window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(JSON.stringify({protocolVersion:1,requestId:'report-unavailable-'+Date.now(),type:'report.unavailable',payload:{message:String(e&&e.message||e)}}));}})(); true;`;
const REPORT_REFRESH_JS = `${SITE_BRIDGE_JS}
(function(){
  var methods=['bridge-collector','dom-scan','direct-dom','performance-resources','storage-scan','playlist-inspection','native-delivery'];
  var post=function(type,payload){if(window.ReactNativeWebView&&window.ReactNativeWebView.postMessage)window.ReactNativeWebView.postMessage(JSON.stringify({protocolVersion:1,requestId:'report-refresh-'+Date.now()+'-'+Math.random().toString(16).slice(2),type:type,payload:payload||{}}));};
  var run=function(attempt){
    try {
      var collector=window.__mazCollectPageInfo;
      post('report.started',{url:location.href,readyState:document.readyState,attempt:attempt,bridge:typeof collector==='function',methods:methods});
      if(typeof collector==='function'){collector();return true;}
    } catch(e) { post('report.unavailable',{message:String(e&&e.message||e),url:location.href,method:'bridge-collector',attempt:attempt}); }
    return false;
  };
  run(0);
  [350,1000,2200,4500].forEach(function(ms,index){setTimeout(function(){run(index+1);},ms);});
  setTimeout(function(){${FALLBACK_REPORT_JS}},6000);
})(); true;`;
	const DIRECT_REPORT_JS = `(function(){try{var msg=function(p){if(window.ReactNativeWebView&&window.ReactNativeWebView.postMessage)window.ReactNativeWebView.postMessage(JSON.stringify({protocolVersion:1,requestId:'direct-report-'+Date.now()+'-'+Math.random(),type:'page.info',payload:p}));};var keys=function(s){try{var a=[];for(var i=0;i<s.length&&i<100;i++)a.push(s.key(i));return a.filter(Boolean);}catch(e){return[];}};var media=[];try{Array.prototype.slice.call(document.querySelectorAll('video,audio,source')).forEach(function(x){var u=x.currentSrc||x.src||x.getAttribute('src')||'';if(u)media.push({tag:x.tagName.toLowerCase(),src:u,currentSrc:x.currentSrc||undefined,type:x.getAttribute('type')||undefined});});}catch(e){}var resources=[];try{performance.getEntriesByType('resource').slice(-300).forEach(function(x){var u=String(x.name||'');if(/video|media|blob|m3u8|mpd|fetch|xhr|segment|\.ts(?:[?#]|$)/i.test(u+' '+(x.initiatorType||'')))resources.push({url:u,initiatorType:x.initiatorType||undefined,size:x.transferSize||undefined,duration:x.duration||undefined});});}catch(e){}var links=[];resources.forEach(function(x){if(/\.(m3u8|mpd)(?:[?#]|$)/i.test(x.url)&&!links.some(function(y){return y.url===x.url;}))links.push({url:x.url,text:'playlist'});});var localKeys=[],sessionKeys=[];try{localKeys=keys(window.localStorage);}catch(e){}try{sessionKeys=keys(window.sessionStorage);}catch(e){}msg({id:'direct-page-'+Date.now(),capturedAt:new Date().toISOString(),url:location.href,title:document.title||'',readyState:document.readyState,referrer:document.referrer||'',media:media,videoLinks:links,resources:resources,storage:{indexedDbNames:[],cacheNames:[],localStorageKeys:localKeys,sessionStorageKeys:sessionKeys},bridge:{installed:false,fallback:true,reason:'native-direct-probe',methods:['direct-dom','performance-resources','storage-scan','playlist-inspection','native-delivery']}});}catch(e){if(window.ReactNativeWebView)window.ReactNativeWebView.postMessage(JSON.stringify({protocolVersion:1,requestId:'direct-report-error-'+Date.now(),type:'report.unavailable',payload:{message:String(e&&e.message||e),method:'native-direct-probe'}}));}})(); true;`;
const PANEL_URI = "file:///android_asset/panel-5.html";
const PANEL_MESSAGE_TYPES = new Set(["panel.ready", "open-site", "files.list", "file.open", "file.delete", "file.rename", "theme-change", "report.refresh", "report.save", "report.export.zip", "report.share.zip", "report.save.downloads"]);
const SITE_MESSAGE_TYPES = new Set(["download.url", "transfer.start", "transfer.chunk", "transfer.complete", "transfer.failed", "page.info", "report.started", "report.unavailable"]);
type Mode = "ui" | "browser" | "player";

function NativePlayer({ file, onClose }: { file: OfflineVideo; onClose: () => void }) {
  const player = useVideoPlayer(file.localUri, (p) => { p.play(); });
  return <View style={styles.player}><SafeAreaView edges={["top"]} style={styles.playerBar}><Pressable onPress={onClose} style={styles.close}><MaterialIcons name="arrow-forward" size={24} color="#fff" /></Pressable><Text style={styles.playerTitle} numberOfLines={1}>{file.displayName}</Text></SafeAreaView><VideoView player={player} style={styles.video} nativeControls /></View>;
}

export default function HomeScreen() {
  const panelRef = useRef<WebView>(null);
  const browserRef = useRef<WebView>(null);
  const filesRef = useRef<OfflineVideo[]>([]);
  const reportsRef = useRef<PageReport[]>([]);
  const rawZipRef = useRef<{ uri: string; name: string; sizeBytes: number } | null>(null);
  const blobTransfers = useRef(new BlobTransferManager()).current;
  const [mode, setMode] = useState<Mode>("ui");
  const [browserMounted, setBrowserMounted] = useState(false);
  const [browserUrl, setBrowserUrl] = useState(SITE);
  const [browserSourceUrl, setBrowserSourceUrl] = useState(SITE);
  const browserUrlRef = useRef(SITE);
  const [browserTitle, setBrowserTitle] = useState("biomaze.ir");
  const [browserCanGoBack, setBrowserCanGoBack] = useState(false);
  const [activeFile, setActiveFile] = useState<OfflineVideo | null>(null);
  const [uiError, setUiError] = useState<string | null>(null);
  const [browserLoading, setBrowserLoading] = useState(false);
  const [browserError, setBrowserError] = useState<string | null>(null);
  const browserLoadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [state, dispatch] = useReducer(libraryReducer, initialLibraryState);

  const applySnapshot = useCallback((next: OfflineVideo[]) => { filesRef.current = next; }, []);
  const refreshFiles = useCallback(async () => { const snapshot = await offlineRepository.initialize(); applySnapshot(snapshot.files); dispatch({ type: "SNAPSHOT", revision: snapshot.revision }); return snapshot.files; }, [applySnapshot]);
  useEffect(() => { void refreshFiles().catch((e) => dispatch({ type: "ERROR", message: String(e?.message || e) })); }, [refreshFiles]);
  useEffect(() => { const sub = BackHandler.addEventListener("hardwareBackPress", () => { if (mode === "player") { setMode("ui"); return true; } if (mode === "browser" && browserCanGoBack) { browserRef.current?.goBack(); return true; } if (mode === "browser") { setMode("ui"); return true; } return false; }); return () => sub.remove(); }, [mode, browserCanGoBack]);

  const pushSnapshot = useCallback((list = filesRef.current, revision = state.revision) => { panelRef.current?.injectJavaScript(`window.receiveFilesSnapshot && window.receiveFilesSnapshot(${JSON.stringify({ revision, files: list })}); true;`); }, [state.revision]);
  const pushReports = useCallback((list = reportsRef.current) => { panelRef.current?.injectJavaScript(`window.receivePageReports && window.receivePageReports(${JSON.stringify(list)}); true;`); }, []);
  const pushReportStatus = useCallback((message: string) => { panelRef.current?.injectJavaScript(`window.receiveReportStatus && window.receiveReportStatus(${JSON.stringify(message)}); true;`); }, []);
  const pushReportProgress = useCallback((message: string) => { panelRef.current?.injectJavaScript(`window.receiveReportProgress && window.receiveReportProgress(${JSON.stringify(message)}); true;`); }, []);
  const exportRawZip = useCallback(async () => {
    if (!reportsRef.current.length) throw new Error("NO_PAGE_REPORT");
    const result = await createRawBundle(reportsRef.current);
    rawZipRef.current = result;
    panelRef.current?.injectJavaScript(`window.receiveRawBundleReady && window.receiveRawBundleReady(${JSON.stringify({ name: result.name, sizeBytes: result.sizeBytes })}); true;`);
    return result;
  }, []);
  const saveReports = useCallback(async () => {
    const base = FileSystem.documentDirectory;
    if (!base) throw new Error("NO_STORAGE");
    const dir = `${base}reports/`;
    await FileSystem.makeDirectoryAsync(dir, { intermediates: true }).catch(() => undefined);
    const name = `mazvideo-page-report-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
    const uri = `${dir}${name}`;
    await FileSystem.writeAsStringAsync(uri, JSON.stringify({ generatedAt: new Date().toISOString(), pages: reportsRef.current }, null, 2));
    panelRef.current?.injectJavaScript(`window.receiveReportSaved && window.receiveReportSaved(${JSON.stringify({ name, uri })}); true;`);
  }, []);
  const sendFiles = useCallback(async () => { const snapshot = await offlineRepository.refresh(); applySnapshot(snapshot.files); dispatch({ type: "SNAPSHOT", revision: snapshot.revision }); pushSnapshot(snapshot.files, snapshot.revision); }, [applySnapshot, pushSnapshot]);

  const downloadVideo = useCallback(async (url: string, nameHint?: string, cookie?: string, pageUrl?: string) => {
    try {
      const result = await downloadDirect(url, nameHint, undefined, { cookie, referer: pageUrl, userAgent: "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/124.0.0.0 Mobile Safari/537.36" });
      const snapshot = await offlineRepository.refresh();
      applySnapshot(snapshot.files);
      dispatch({ type: "SNAPSHOT", revision: snapshot.revision });
      pushSnapshot(snapshot.files, snapshot.revision);
      void result;
    } catch (error) {
      const code = error instanceof Error ? error.message : "DOWNLOAD_FAILED";
      if (mode === "browser") setBrowserError(`ذخیرهٔ ویدئو انجام نشد (${code})`);
      else setUiError(`ذخیرهٔ ویدئو انجام نشد (${code})`);
    }
  }, [applySnapshot, mode, pushSnapshot]);

  const onMessage = useCallback(async (event: WebViewMessageEvent) => {
    const message = decode(event.nativeEvent.data); if (!message) return;
    const p = payloadOf<Record<string, any>>(message);
    try {
      if (message.type === "panel.ready") { const snapshot = await offlineRepository.initialize(); applySnapshot(snapshot.files); dispatch({ type: "SNAPSHOT", revision: snapshot.revision }); pushSnapshot(snapshot.files, snapshot.revision); pushReports(); return; }
      if (message.type === "open-site") { const next = browserUrlRef.current || String(p.url || SITE); browserUrlRef.current = next; setBrowserUrl(next); setBrowserSourceUrl(next); setBrowserMounted(true); setUiError(null); setBrowserError(null); setMode("browser"); return; }
      if (message.type === "report.refresh") {
        if (!browserMounted || !browserRef.current) { pushReportStatus("صفحهٔ سایت هنوز باز نشده است؛ ابتدا سایت را باز کنید و دوباره تلاش کنید."); return; }
        pushReportProgress("اتصال به صفحهٔ ویدئو برقرار شد؛ collector در همان صفحه اجرا می‌شود…");
        const webview = browserRef.current;
        // Use separate native injections. A single large script can be dropped
        // by Android WebView while a SPA renderer is busy with video playback.
        webview.injectJavaScript(DIRECT_REPORT_JS);
        webview.injectJavaScript(`${SITE_BRIDGE_JS} true;`);
        webview.injectJavaScript(REPORT_REFRESH_JS);
        [700, 1800, 3500, 6000].forEach((delay) => setTimeout(() => {
          webview.injectJavaScript(DIRECT_REPORT_JS);
          webview.injectJavaScript(REPORT_REFRESH_JS);
        }, delay));
        return;
      }
      if (message.type === "report.save") { await saveReports(); return; }
      if (message.type === "report.export.zip") { await exportRawZip(); return; }
      if (message.type === "report.share.zip") { const bundle = rawZipRef.current ?? await exportRawZip(); await shareRawBundle(bundle.uri); return; }
      if (message.type === "report.save.downloads") { const bundle = rawZipRef.current ?? await exportRawZip(); await saveRawBundleToDownloads(bundle.uri, bundle.name); panelRef.current?.injectJavaScript(`window.receiveRawBundleSaved && window.receiveRawBundleSaved(${JSON.stringify({ name: bundle.name })}); true;`); return; }
      if (message.type === "download.url") { await downloadVideo(String(p.url || ""), String(p.name || ""), String(p.cookie || ""), String(p.pageUrl || browserUrlRef.current)); return; }
      if (message.type === "transfer.start") { const id = String(p.transferId || ""); if (blobTransfers.start({ transferId: id, name: String(p.name || ""), mime: String(p.mime || "video/mp4"), total: Number(p.total), byteLength: Number(p.byteLength) })) dispatch({ type: "TRANSFER_START", id, total: Number(p.byteLength) }); return; }
      if (message.type === "transfer.chunk") { const id = String(p.transferId || ""); const index = Number(p.index); if (!blobTransfers.chunk(id, index, String(p.data || ""))) throw new Error("TRANSFER_CHUNK_REJECTED"); const progress = blobTransfers.progress(id); if (progress) dispatch({ type: "TRANSFER_PROGRESS", id, received: progress.received }); browserRef.current?.injectJavaScript(`window.__mazAck && window.__mazAck(${JSON.stringify(id)},${index}); true;`); return; }
      if (message.type === "transfer.failed") { throw new Error(String(p.error || "BLOB_READ_FAILED")); }
      if (message.type === "transfer.complete") { const id = String(p.transferId || ""); dispatch({ type: "TRANSFER_VERIFY", id }); await blobTransfers.complete(id); dispatch({ type: "TRANSFER_COMMIT", id }); const snapshot = await offlineRepository.refresh(); applySnapshot(snapshot.files); dispatch({ type: "SNAPSHOT", revision: snapshot.revision }); pushSnapshot(snapshot.files, snapshot.revision); return; }
      if (message.type === "page.info") { const report = p as unknown as PageReport; if (!report || typeof report.url !== "string" || !report.id) return; const streams = Array.isArray(report.resources) ? report.resources.filter((item) => /\.(m3u8|mpd)(?:[?#]|$)/i.test(String(item.url || ""))).map((item) => ({ url: String(item.url), text: "HLS stream" })) : []; const normalized = { ...report, videoLinks: Array.isArray(report.videoLinks) && report.videoLinks.length ? report.videoLinks : streams }; const hasFullReport = reportsRef.current.some((item) => item.url === normalized.url && item.bridge?.installed && !item.bridge?.fallback); if (normalized.bridge?.fallback && hasFullReport) { pushReports(); return; } reportsRef.current = [normalized, ...reportsRef.current.filter((item) => item.id !== normalized.id)].slice(0, 20); pushReports(); return; }
      if (message.type === "report.started") { pushReportProgress(`collector شروع شد: ${String(p.url || browserUrlRef.current)}`); return; }
      if (message.type === "report.unavailable") { pushReportProgress(`یک روش استخراج آماده نبود؛ روش‌های جایگزین ادامه دارند. ${String(p.message || "")}`); return; }
      if (message.type === "files.list") { await sendFiles(); return; }
      if (message.type === "file.open") { const file = filesRef.current.find((item) => item.id === String(p.id)); if (file) { const check = await FileSystem.getInfoAsync(file.localUri); if (check.exists) { setActiveFile(file); setMode("player"); } } return; }
      if (message.type === "file.delete") { const next = await offlineRepository.remove(String(p.id)); applySnapshot(next.files); dispatch({ type: "SNAPSHOT", revision: next.revision }); pushSnapshot(next.files, next.revision); return; }
      if (message.type === "file.rename") { const updated = await offlineRepository.rename(String(p.id), String(p.name || "")); const next = await offlineRepository.refresh(); applySnapshot(next.files); dispatch({ type: "SNAPSHOT", revision: next.revision }); pushSnapshot(next.files, next.revision); void updated; return; }
    } catch (error) { const messageText = String(error instanceof Error ? error.message : error); const transferId = String(p.transferId || ""); if (transferId) { blobTransfers.abort(transferId); browserRef.current?.injectJavaScript(`window.__mazNack && window.__mazNack(${JSON.stringify(transferId)}); true;`); } dispatch({ type: "ERROR", message: messageText }); if (message.type.startsWith("transfer.")) dispatch({ type: "TRANSFER_FAIL", id: transferId, message: messageText }); if (mode === "browser") setBrowserError("عملیات با فایل انجام نشد؛ فایل ناقص یا دسترسی‌ناپذیر است."); else setUiError("عملیات با فایل انجام نشد؛ فایل ناقص یا دسترسی‌ناپذیر است."); }
  }, [applySnapshot, blobTransfers, browserMounted, downloadVideo, mode, pushReportProgress, pushReportStatus, pushReports, pushSnapshot, saveReports, sendFiles, exportRawZip]);
  const onPanelMessage = useCallback((event: WebViewMessageEvent) => {
    const message = decode(event.nativeEvent.data);
    if (!message || !PANEL_MESSAGE_TYPES.has(message.type)) return;
    void onMessage(event);
  }, [onMessage]);
  const onSiteMessage = useCallback((event: WebViewMessageEvent) => {
    const message = decode(event.nativeEvent.data);
    if (!message || !SITE_MESSAGE_TYPES.has(message.type)) return;
    const reportMessage = message.type === "page.info" || message.type === "report.started" || message.type === "report.unavailable";
    if (reportMessage) { void onMessage(event); return; }
    const rawUrl = browserUrlRef.current;
    try {
      const host = new URL(rawUrl).hostname.toLowerCase();
      if (!(host === "biomaze.ir" || host.endsWith(".biomaze.ir"))) return;
    } catch { return; }
    void onMessage(event);
  }, [onMessage]);

  const onPanelLoad = useCallback(() => { setTimeout(() => pushSnapshot(), 80); }, [pushSnapshot]);
  const clearBrowserLoadTimer = useCallback(() => { if (browserLoadTimer.current) { clearTimeout(browserLoadTimer.current); browserLoadTimer.current = null; } }, []);
  const beginBrowserLoad = useCallback(() => {
    clearBrowserLoadTimer();
    setBrowserError(null);
    setBrowserLoading(true);
    browserLoadTimer.current = setTimeout(() => {
      setBrowserLoading(false);
      setBrowserError("بارگذاری صفحه بیش از حد طول کشید. اتصال را بررسی کنید یا دوباره تلاش کنید.");
    }, 20000);
  }, [clearBrowserLoadTimer]);
  const finishBrowserLoad = useCallback(() => { clearBrowserLoadTimer(); setBrowserLoading(false); }, [clearBrowserLoadTimer]);
  useEffect(() => () => clearBrowserLoadTimer(), [clearBrowserLoadTimer]);
  const onBrowserNavigation = (nav: WebViewNavigation) => { const next = nav.url || browserUrlRef.current; browserUrlRef.current = next; setBrowserUrl(next); setBrowserCanGoBack(nav.canGoBack); setBrowserTitle(nav.title || next.replace(/^https?:\/\//, "").split("/")[0]); };
  const onFileDownload = useCallback(async (event: NativeSyntheticEvent<FileDownload>) => { await downloadVideo(event.nativeEvent.downloadUrl, undefined, undefined, browserUrlRef.current); }, [downloadVideo]);
  const onBrowserLoadEnd = useCallback(() => {
    finishBrowserLoad();
    // Android WebView can skip an injected script on SPA transitions or after a
    // renderer process pause. Re-install the bridge on every completed document.
    browserRef.current?.injectJavaScript(`${SITE_BRIDGE_JS} true;`);
  }, [finishBrowserLoad]);
  const address = (browserUrl.replace(/^https?:\/\//, "").split("/")[0] || browserTitle || "biomaze.ir").toLowerCase();
  const retryBrowser = useCallback(() => { setBrowserError(null); beginBrowserLoad(); browserRef.current?.reload(); }, [beginBrowserLoad]);
  const header = <SafeAreaView edges={["top"]} style={styles.headerSafe}><View style={styles.nativeHeader}><Pressable onPress={() => { finishBrowserLoad(); setMode("ui"); }} style={styles.headerButton}><MaterialIcons name="arrow-back" size={23} color="#18212b" /></Pressable><LinearGradient colors={["#14897F", "#3388FF", "#7B5CF0", "#E8557A"]} start={{ x: 0, y: 0.5 }} end={{ x: 1, y: 0.5 }} style={styles.addressBar}><View style={styles.addressContent}><MaterialIcons name="lock" size={19} color="#fff" /><Text style={styles.addressText} numberOfLines={1}>{address}</Text></View></LinearGradient><Pressable onPress={retryBrowser} style={styles.headerButton}><MaterialIcons name="refresh" size={22} color="#18212b" /></Pressable></View></SafeAreaView>;
  return <View style={styles.root}>
    <View pointerEvents={mode === "ui" ? "auto" : "none"} style={[styles.surface, mode === "ui" ? styles.surfaceVisible : styles.surfaceHidden]}>
      <WebView ref={panelRef} source={{ uri: PANEL_URI }} style={styles.browser} originWhitelist={["*"]} javaScriptEnabled domStorageEnabled allowFileAccess onMessage={onPanelMessage} onLoadEnd={onPanelLoad} onError={(event) => setUiError(event.nativeEvent.description || "بارگذاری رابط برنامه ناموفق بود")} />
    </View>
    {browserMounted ? <View pointerEvents={mode === "browser" ? "auto" : "none"} style={[styles.surface, mode === "browser" ? styles.surfaceVisible : styles.surfaceHidden]}>
      <View style={styles.browserShell}>{header}<View style={styles.browserViewport}><WebView ref={browserRef} source={{ uri: browserSourceUrl }} style={styles.browser} javaScriptEnabled domStorageEnabled allowsFullscreenVideo setSupportMultipleWindows={false} onLoadStart={beginBrowserLoad} onNavigationStateChange={onBrowserNavigation} onMessage={onSiteMessage} onShouldStartLoadWithRequest={(request) => { if (/^https?:/i.test(request.url)) { if (/\.(mp4|m4v|webm|mov|mkv|3gp|ts)(?:[?#]|$)/i.test(request.url)) { void downloadVideo(request.url, undefined, undefined, browserUrlRef.current); return false; } return true; } void Linking.openURL(request.url).catch(() => undefined); return false; }} injectedJavaScriptBeforeContentLoaded={SITE_BRIDGE_JS} injectedJavaScript={SITE_BRIDGE_JS} onLoadEnd={onBrowserLoadEnd} onFileDownload={onFileDownload} onError={(event) => { finishBrowserLoad(); setBrowserError(event.nativeEvent.description || "بارگذاری سایت ناموفق بود"); }} onHttpError={(event) => { const { statusCode, url } = event.nativeEvent; if (statusCode >= 500 && url === browserUrlRef.current) { finishBrowserLoad(); setBrowserError("سرور سایت پاسخ نمی‌دهد؛ صفحهٔ اصلی را دوباره امتحان کنید."); } }} /><View pointerEvents="none" style={[styles.browserLoader, (!browserLoading || browserError) && styles.hiddenLoader]} /><View pointerEvents="none" style={styles.browserProgress} />{browserError ? <View style={styles.browserError}><Text style={styles.browserErrorTitle}>مشکل در ارتباط با سایت</Text><Text style={styles.browserErrorText}>{browserError}</Text><Pressable style={styles.retry} onPress={retryBrowser}><Text style={styles.retryText}>تلاش دوباره</Text></Pressable></View> : null}</View></View>
    </View> : null}
    {mode === "player" && activeFile ? <View style={styles.playerOverlay}><NativePlayer file={activeFile} onClose={() => setMode("ui")} /></View> : null}
    {uiError ? <View style={styles.uiError}><Text style={styles.errorTitle}>خطا در عملیات</Text><Text style={styles.loaderText}>{uiError}</Text><Pressable style={styles.retry} onPress={() => setUiError(null)}><Text style={styles.retryText}>تلاش دوباره</Text></Pressable></View> : null}
  </View>;
}

  const styles = StyleSheet.create({ root: { flex: 1, backgroundColor: "#f1f1f3" }, surface: { ...StyleSheet.absoluteFill }, surfaceVisible: { opacity: 1, zIndex: 1 }, surfaceHidden: { opacity: 0, zIndex: 0 }, browserShell: { flex: 1, backgroundColor: "#0D47A1" }, browserViewport: { flex: 1, backgroundColor: "#0D47A1", position: "relative" }, browser: { flex: 1, backgroundColor: "#0D47A1" }, browserLoader: { position: "absolute", top: 0, left: 0, right: 0, height: 3, backgroundColor: "#3388FF" }, hiddenLoader: { opacity: 0 }, browserProgress: { position: "absolute", top: 0, left: 0, width: "38%", height: 3, backgroundColor: "#bfe8ff" }, browserError: { position: "absolute", left: 12, right: 12, bottom: 12, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(7,20,38,.94)", borderRadius: 16, padding: 16 }, browserErrorTitle: { color: "#fff", fontSize: 18, fontWeight: "800", textAlign: "center", marginBottom: 10 }, browserErrorText: { color: "#d9efff", fontSize: 14, textAlign: "center", lineHeight: 22, marginBottom: 18 }, headerSafe: { backgroundColor: "#fff" }, nativeHeader: { height: 60, backgroundColor: "#fff", flexDirection: "row", alignItems: "center", justifyContent: "center", paddingHorizontal: 12, gap: 8 }, headerButton: { width: 42, height: 42, borderRadius: 21, alignItems: "center", justifyContent: "center", backgroundColor: "#f4f7f9", borderWidth: 1, borderColor: "#dfe5ea" }, addressBar: { flex: 1, height: 42, borderRadius: 22, justifyContent: "center" }, addressContent: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7, paddingHorizontal: 10 }, addressText: { color: "#fff", fontSize: 14, fontWeight: "800", textAlign: "center" }, loader: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: "#f1f1f3", gap: 12, padding: 24 }, loaderText: { color: "#fff", fontSize: 13, textAlign: "center" }, errorTitle: { color: "#fff", fontSize: 18, fontWeight: "800", textAlign: "center" }, retry: { backgroundColor: "#1d8fd0", borderRadius: 22, paddingHorizontal: 26, paddingVertical: 12 }, retryText: { color: "#fff", fontWeight: "700" }, uiError: { ...StyleSheet.absoluteFill, zIndex: 60, alignItems: "center", justifyContent: "center", backgroundColor: "#f1f1f3", gap: 12, padding: 24 }, playerOverlay: { ...StyleSheet.absoluteFill, zIndex: 50 }, player: { flex: 1, backgroundColor: "#000" }, playerBar: { minHeight: 58, backgroundColor: "#000", flexDirection: "row", alignItems: "center", paddingHorizontal: 12, gap: 10 }, close: { width: 40, height: 40, alignItems: "center", justifyContent: "center" }, playerTitle: { flex: 1, color: "#fff", fontSize: 15, fontWeight: "800", textAlign: "right" }, video: { flex: 1, width: "100%" } });
