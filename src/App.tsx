import React, { useState, useEffect, useRef } from "react";
import { Activity, Play, Square, Terminal, Settings, Database, Info, AlertCircle, Clock } from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import CryptoJS from "crypto-js";

interface LogEntry {
  id: string;
  timestamp: string;
  message: string;
  type: "info" | "success" | "error" | "warning";
  details?: any;
}

interface SeedingConfig {
  trackerUrl: string;
  infoHash: string;
  peerId: string;
  port: number;
  uploaded: number;
  downloaded: number;
  left: number;
  // Advanced spoofing params
  passkey?: string;
  key?: string;
  numwant?: number;
  compact: boolean;
  no_peer_id: boolean;
  supportcrypto: boolean;
  corrupt: number;
  redundant: number;
  userAgent: string;
  customHeaders: string;
  salt?: string;
  autoCalculateKey: boolean;
}

const LogDetailsViewer = ({ details }: { details: { request: any; response: any } }) => {
  const [activeTab, setActiveTab] = useState<"request" | "response">("response");

  return (
    <div className="flex flex-col">
      <div className="flex border-b border-[#333] bg-black/50">
        <button
          onClick={() => setActiveTab("request")}
          className={`px-3 py-1 text-[10px] uppercase font-bold tracking-wider transition-colors ${
            activeTab === "request" ? "bg-[#00ff00] text-black" : "text-gray-500 hover:text-white"
          }`}
        >
          Request Info
        </button>
        <button
          onClick={() => setActiveTab("response")}
          className={`px-3 py-1 text-[10px] uppercase font-bold tracking-wider transition-colors ${
            activeTab === "response" ? "bg-[#00ff00] text-black" : "text-gray-500 hover:text-white"
          }`}
        >
          Tracker Response
        </button>
      </div>
      <div className="p-2 overflow-x-auto">
        <pre className="text-[10px] text-gray-400">
          {JSON.stringify(activeTab === "request" ? details.request : details.response, null, 2)}
        </pre>
      </div>
    </div>
  );
};

export default function App() {
  const [config, setConfig] = useState<SeedingConfig>({
    trackerUrl: `${window.location.origin}/announce`,
    infoHash: "1234567890abcdef1234567890abcdef12345678",
    peerId: import.meta.env.VITE_PEER_ID || "",
    port: 26881,
    uploaded: 0,
    downloaded: 0,
    left: 0,
    passkey: import.meta.env.VITE_PASSKEY || "",
    key: "",
    numwant: 200,
    compact: true,
    no_peer_id: true,
    supportcrypto: true,
    corrupt: 0,
    redundant: 0,
    userAgent: import.meta.env.VITE_USER_AGENT || "",
    customHeaders: "Accept-Encoding: gzip\nConnection: close",
    salt: "tracker_salt",
    autoCalculateKey: true,
  });

  const [isSeeding, setIsSeeding] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [autoAnnounce, setAutoAnnounce] = useState(true);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [lastRequest, setLastRequest] = useState<any>(null);
  const [trackerStats, setTrackerStats] = useState<any>(null);
  const [nextAnnounce, setNextAnnounce] = useState<number | null>(null);
  const [intervalTime, setIntervalTime] = useState<number>(1800); // Default 30 mins
  const [now, setNow] = useState(Date.now());
  const timerRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    const ticker = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(ticker);
  }, []);

  useEffect(() => {
    if (config.autoCalculateKey && config.passkey && config.infoHash) {
      try {
        const hmac = CryptoJS.HmacSHA1(config.infoHash + (config.salt || ""), config.passkey);
        const calculatedKey = hmac.toString(CryptoJS.enc.Hex).substring(0, 8).toUpperCase();
        if (calculatedKey !== config.key) {
          setConfig(prev => ({ ...prev, key: calculatedKey }));
        }
      } catch (e) {
        console.error("Key calculation error", e);
      }
    }
  }, [config.autoCalculateKey, config.passkey, config.infoHash, config.salt]);

  const fetchTrackerStats = async () => {
    try {
      const response = await fetch("/api/tracker-stats");
      const data = await response.json();
      setTrackerStats(data);
    } catch (error) {
      console.error("Failed to fetch tracker stats", error);
    }
  };

  const fetchServerLogs = async () => {
    try {
      const response = await fetch("/api/server-logs");
      const data = await response.json();
      
      setLogs((prev) => {
        const existingIds = new Set(prev.map(l => l.id));
        const newLogs = data
          .filter((l: any) => !existingIds.has(l.id))
          .map((l: any) => {
            return {
              ...l,
              timestamp: new Date(l.timestamp).toLocaleTimeString(),
              message: `[SERVER] ${l.message}`
            };
          });
        
        if (newLogs.length === 0) return prev;
        return [...newLogs, ...prev].slice(0, 100);
      });
    } catch (error) {
      console.error("Failed to fetch server logs", error);
    }
  };

  useEffect(() => {
    fetchTrackerStats();
    fetchServerLogs();
    const interval = setInterval(() => {
      fetchTrackerStats();
      fetchServerLogs();
    }, 5000);
    return () => clearInterval(interval);
  }, []);

  const addLog = (message: string, type: LogEntry["type"] = "info", details?: any) => {
    const newLog: LogEntry = {
      id: Math.random().toString(36).substr(2, 9),
      timestamp: new Date().toLocaleTimeString(),
      message,
      type,
      details,
    };
    if (details?.request) {
      setLastRequest(details.request);
    }
    setLogs((prev) => [newLog, ...prev].slice(0, 100));
  };

  const announce = async (event?: string) => {
    addLog(`Sending announce request${event ? ` (event: ${event})` : ""}...`, "info");
    setIsConnecting(true);
    
    try {
      const response = await fetch("/api/announce", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...config, event }),
      });

      const data = await response.json();

      if (!response.ok) {
        const error = new Error(data.error || "Announce failed") as any;
        error.details = data.details;
        throw error;
      }

      addLog("Announce successful", "success", {
        request: data.request,
        response: data.response
      });

      if (autoAnnounce) {
        if (data.response.interval) {
          const interval = parseInt(data.response.interval);
          setIntervalTime(interval);
          setNextAnnounce(Date.now() + interval * 1000);
        } else {
          // Fallback if tracker doesn't return interval
          setNextAnnounce(Date.now() + intervalTime * 1000);
        }
      } else {
        setNextAnnounce(null);
      }
    } catch (error: any) {
      addLog(`Announce failed: ${error.message}`, "error", error.details ? { details: error.details } : null);
      // Don't stop seeding automatically on transient errors, 
      // let the user decide or wait for next auto-announce
      if (event === "started") {
        // If the initial start fails, we might want to stay in "seeding" mode 
        // so the user can fix config and retry without the UI disappearing
      }
    } finally {
      setIsConnecting(false);
    }
  };

  const startSeeding = () => {
    if (!config.infoHash || config.infoHash.length !== 40) {
      addLog("Invalid Info Hash. Must be 40 hex characters.", "error");
      return;
    }
    setIsSeeding(true);
    announce("started");
  };

  const stopSeeding = () => {
    setIsSeeding(false);
    announce("stopped");
    setNextAnnounce(null);
  };

  useEffect(() => {
    if (isSeeding && autoAnnounce && nextAnnounce) {
      const delay = nextAnnounce - now;
      if (delay <= 0) {
        announce();
      }
    }
  }, [isSeeding, autoAnnounce, nextAnnounce, now]);

  useEffect(() => {
    // If user toggles auto-announce ON while seeding, schedule the next one
    if (isSeeding && autoAnnounce && !nextAnnounce) {
      setNextAnnounce(Date.now() + intervalTime * 1000);
    }
  }, [autoAnnounce, isSeeding]);

  const handleConfigChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const { name, value, type } = e.target;
    const isCheckbox = type === "checkbox";
    const checked = (e.target as HTMLInputElement).checked;

    setConfig((prev) => ({
      ...prev,
      [name]: isCheckbox ? checked : 
              (name === "port" || name === "uploaded" || name === "downloaded" || name === "left" || name === "numwant" || name === "corrupt" || name === "redundant"
                ? parseInt(value) || 0 
                : value),
    }));
  };

  return (
    <div className="min-h-screen tech-grid p-4 md:p-8">
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Header */}
        <header className="flex items-center justify-between border-b border-[#333] pb-4">
          <div className="flex items-center gap-3">
            <Activity className="text-[#00ff00] w-8 h-8" />
            <div>
              <h1 className="text-2xl font-bold tracking-tighter uppercase italic">Tracker Seeder v1.0</h1>
              <p className="text-xs text-gray-500 font-mono">MISSION CONTROL // STATUS: {isSeeding ? "ACTIVE" : "IDLE"}</p>
            </div>
          </div>
          <div className="flex items-center gap-4">
            {isSeeding && (
              <>
                <button
                  onClick={() => setAutoAnnounce(!autoAnnounce)}
                  className={`tech-button flex items-center gap-2 ${autoAnnounce ? "border-[#00ff00] text-[#00ff00] bg-[#004400]/20" : "border-gray-500 text-gray-500 bg-gray-900/20"}`}
                >
                  <Clock className={`w-4 h-4 ${autoAnnounce ? "animate-pulse" : ""}`} />
                  {autoAnnounce ? "Auto: ON" : "Auto: OFF"}
                </button>

                {nextAnnounce && autoAnnounce && (
                  <div className="flex items-center gap-2 text-[#00ff00] font-mono text-sm bg-[#004400]/30 px-3 py-1 rounded border border-[#00ff00]/30">
                    <Clock className="w-4 h-4 animate-pulse" />
                    <span className="font-bold">NEXT: {Math.max(0, Math.floor((nextAnnounce - now) / 1000))}s</span>
                  </div>
                )}

                <button
                  onClick={() => announce()}
                  disabled={isConnecting}
                  className={`tech-button flex items-center gap-2 border-blue-500 text-blue-500 bg-blue-900/20 hover:bg-blue-500 hover:text-white ${isConnecting ? "opacity-50 cursor-not-allowed" : ""}`}
                >
                  <Activity className={`w-4 h-4 ${isConnecting ? "animate-spin" : ""}`} />
                  {isConnecting ? "Announcing..." : "Force Announce"}
                </button>
              </>
            )}
            <button
              onClick={isSeeding ? stopSeeding : startSeeding}
              className={`tech-button flex items-center gap-2 ${isSeeding ? "border-red-500 text-red-500 bg-red-900/20 hover:bg-red-500 hover:text-white" : ""}`}
            >
              {isSeeding ? <Square className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              {isSeeding ? "Stop Seeding" : "Start Seeding"}
            </button>
          </div>
        </header>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Configuration Panel */}
          <div className="lg:col-span-1 space-y-6">
            <section className="tech-border p-4 bg-[#111]">
              <div className="flex items-center gap-2 mb-4 text-gray-400 uppercase text-xs font-bold tracking-widest">
                <Settings className="w-4 h-4" />
                <span>Configuration</span>
              </div>
              <div className="space-y-4">
                <div className="space-y-1">
                  <label className="text-[10px] uppercase text-gray-500 font-mono">Tracker URL</label>
                  <input
                    name="trackerUrl"
                    value={config.trackerUrl}
                    onChange={handleConfigChange}
                    className="tech-input w-full text-sm"
                    placeholder="http://..."
                    disabled={isSeeding}
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] uppercase text-gray-500 font-mono">Info Hash (Hex)</label>
                  <input
                    name="infoHash"
                    value={config.infoHash}
                    onChange={handleConfigChange}
                    className="tech-input w-full text-sm"
                    placeholder="40 hex characters"
                    disabled={isSeeding}
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] uppercase text-gray-500 font-mono">Peer ID</label>
                  <input
                    name="peerId"
                    value={config.peerId}
                    onChange={handleConfigChange}
                    className="tech-input w-full text-sm"
                    disabled={isSeeding}
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="text-[10px] uppercase text-gray-500 font-mono">Port</label>
                    <input
                      type="number"
                      name="port"
                      value={config.port}
                      onChange={handleConfigChange}
                      className="tech-input w-full text-sm"
                      disabled={isSeeding}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] uppercase text-gray-500 font-mono">Left (Bytes)</label>
                    <input
                      type="number"
                      name="left"
                      value={config.left}
                      onChange={handleConfigChange}
                      className="tech-input w-full text-sm"
                      disabled={isSeeding}
                    />
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] uppercase text-gray-500 font-mono">Fallback Interval (Seconds)</label>
                  <input
                    type="number"
                    value={intervalTime}
                    onChange={(e) => setIntervalTime(parseInt(e.target.value) || 0)}
                    className="tech-input w-full text-sm"
                    placeholder="1800"
                    disabled={isSeeding}
                  />
                  <p className="text-[9px] text-gray-600 italic">Used if tracker doesn't specify an interval. Periodic sending is automatic once started.</p>
                </div>
              </div>
            </section>

            <section className="tech-border p-4 bg-[#111]">
              <div className="flex items-center gap-2 mb-4 text-yellow-400 uppercase text-xs font-bold tracking-widest">
                <Settings className="w-4 h-4" />
                <span>Advanced Spoofing</span>
              </div>
              <div className="space-y-4">
                <div className="space-y-1">
                  <label className="text-[10px] uppercase text-gray-500 font-mono">User-Agent</label>
                  <input
                    name="userAgent"
                    value={config.userAgent}
                    onChange={handleConfigChange}
                    className="tech-input w-full text-sm"
                    disabled={isSeeding}
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="text-[10px] uppercase text-gray-500 font-mono">Passkey</label>
                    <input
                      name="passkey"
                      value={config.passkey}
                      onChange={handleConfigChange}
                      className="tech-input w-full text-sm"
                      disabled={isSeeding}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] uppercase text-gray-500 font-mono">Salt (for Key)</label>
                    <input
                      name="salt"
                      value={config.salt}
                      onChange={handleConfigChange}
                      className="tech-input w-full text-sm"
                      disabled={isSeeding}
                      placeholder="Optional salt"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="text-[10px] uppercase text-gray-500 font-mono">Key</label>
                    <input
                      name="key"
                      value={config.key}
                      onChange={handleConfigChange}
                      className="tech-input w-full text-sm"
                      disabled={isSeeding || config.autoCalculateKey}
                      placeholder={config.autoCalculateKey ? "Auto-calculated" : ""}
                    />
                  </div>
                  <div className="flex items-end pb-1">
                    <label className="flex items-center gap-2 cursor-pointer group">
                      <input
                        type="checkbox"
                        name="autoCalculateKey"
                        checked={config.autoCalculateKey}
                        onChange={handleConfigChange}
                        className="hidden"
                        disabled={isSeeding}
                      />
                      <div className={`w-4 h-4 border ${config.autoCalculateKey ? 'bg-[#00ff00] border-[#00ff00]' : 'border-gray-600'} flex items-center justify-center`}>
                        {config.autoCalculateKey && <div className="w-2 h-2 bg-black" />}
                      </div>
                      <span className="text-[10px] uppercase text-gray-500 font-mono group-hover:text-gray-300">Auto-calc Key</span>
                    </label>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div className="space-y-1">
                    <label className="text-[10px] uppercase text-gray-500 font-mono">Numwant</label>
                    <input
                      type="number"
                      name="numwant"
                      value={config.numwant}
                      onChange={handleConfigChange}
                      className="tech-input w-full text-sm"
                      disabled={isSeeding}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] uppercase text-gray-500 font-mono">Corrupt</label>
                    <input
                      type="number"
                      name="corrupt"
                      value={config.corrupt}
                      onChange={handleConfigChange}
                      className="tech-input w-full text-sm"
                      disabled={isSeeding}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] uppercase text-gray-500 font-mono">Redundant</label>
                    <input
                      type="number"
                      name="redundant"
                      value={config.redundant}
                      onChange={handleConfigChange}
                      className="tech-input w-full text-sm"
                      disabled={isSeeding}
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-4 pt-2">
                  <label className="flex items-center gap-2 cursor-pointer group">
                    <input
                      type="checkbox"
                      name="compact"
                      checked={config.compact}
                      onChange={handleConfigChange}
                      className="hidden"
                      disabled={isSeeding}
                    />
                    <div className={`w-4 h-4 border ${config.compact ? 'bg-[#00ff00] border-[#00ff00]' : 'border-gray-600'} flex items-center justify-center`}>
                      {config.compact && <div className="w-2 h-2 bg-black" />}
                    </div>
                    <span className="text-[10px] uppercase text-gray-500 font-mono group-hover:text-gray-300">Compact</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer group">
                    <input
                      type="checkbox"
                      name="no_peer_id"
                      checked={config.no_peer_id}
                      onChange={handleConfigChange}
                      className="hidden"
                      disabled={isSeeding}
                    />
                    <div className={`w-4 h-4 border ${config.no_peer_id ? 'bg-[#00ff00] border-[#00ff00]' : 'border-gray-600'} flex items-center justify-center`}>
                      {config.no_peer_id && <div className="w-2 h-2 bg-black" />}
                    </div>
                    <span className="text-[10px] uppercase text-gray-500 font-mono group-hover:text-gray-300">No Peer ID</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer group">
                    <input
                      type="checkbox"
                      name="supportcrypto"
                      checked={config.supportcrypto}
                      onChange={handleConfigChange}
                      className="hidden"
                      disabled={isSeeding}
                    />
                    <div className={`w-4 h-4 border ${config.supportcrypto ? 'bg-[#00ff00] border-[#00ff00]' : 'border-gray-600'} flex items-center justify-center`}>
                      {config.supportcrypto && <div className="w-2 h-2 bg-black" />}
                    </div>
                    <span className="text-[10px] uppercase text-gray-500 font-mono group-hover:text-gray-300">Crypto</span>
                  </label>
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] uppercase text-gray-500 font-mono">Custom Headers (Key: Value)</label>
                  <textarea
                    name="customHeaders"
                    value={config.customHeaders}
                    onChange={handleConfigChange}
                    className="tech-input w-full text-xs h-20 font-mono"
                    placeholder="Accept-Encoding: gzip, br"
                    disabled={isSeeding}
                  />
                  <p className="text-[9px] text-yellow-600 italic">Warning: Do not include tracing headers (x-envoy, x-b3) as they look suspicious.</p>
                </div>
              </div>
            </section>

            <section className="tech-border p-4 bg-[#111]">
              <div className="flex items-center gap-2 mb-4 text-gray-400 uppercase text-xs font-bold tracking-widest">
                <Database className="w-4 h-4" />
                <span>Stats</span>
              </div>
              <div className="space-y-4">
                <div className="space-y-1">
                  <label className="text-[10px] uppercase text-gray-500 font-mono">Uploaded (Bytes)</label>
                  <input
                    type="number"
                    name="uploaded"
                    value={config.uploaded}
                    onChange={handleConfigChange}
                    className="tech-input w-full text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] uppercase text-gray-500 font-mono">Downloaded (Bytes)</label>
                  <input
                    type="number"
                    name="downloaded"
                    value={config.downloaded}
                    onChange={handleConfigChange}
                    className="tech-input w-full text-sm"
                  />
                </div>
              </div>
            </section>

            {lastRequest && (
              <section className="tech-border p-4 bg-[#111]">
                <div className="flex items-center gap-2 mb-4 text-gray-400 uppercase text-xs font-bold tracking-widest">
                  <Terminal className="w-4 h-4" />
                  <span>Last Request Info</span>
                </div>
                <div className="space-y-2 font-mono text-[10px]">
                  <div className="flex justify-between border-b border-[#222] pb-1">
                    <span className="text-gray-500">EVENT</span>
                    <span className="text-[#00ff00]">{lastRequest.params.event || "periodic"}</span>
                  </div>
                  <div className="flex justify-between border-b border-[#222] pb-1">
                    <span className="text-gray-500">PORT</span>
                    <span>{lastRequest.params.port}</span>
                  </div>
                  <div className="space-y-1">
                    <span className="text-gray-500 block">FULL URL</span>
                    <div className="bg-black p-2 rounded break-all text-gray-400 border border-[#222]">
                      {lastRequest.fullUrl}
                    </div>
                  </div>
                </div>
              </section>
            )}

            <section className="tech-border p-4 bg-[#111]">
              <div className="flex items-center gap-2 mb-4 text-blue-400 uppercase text-xs font-bold tracking-widest">
                <Database className="w-4 h-4" />
                <span>Virtual Tracker Status</span>
              </div>
              <div className="space-y-4">
                <div className="bg-black/50 p-2 rounded border border-[#222]">
                  <p className="text-[10px] text-gray-500 uppercase mb-1">Local Announce URL</p>
                  <code className="text-xs text-[#00ff00] break-all">{window.location.origin}/announce</code>
                </div>
                
                <div className="space-y-2">
                  {trackerStats && Object.keys(trackerStats).length > 0 ? (
                    Object.entries(trackerStats).map(([hash, data]: [string, any]) => (
                      <div key={hash} className="border border-[#333] p-2 rounded bg-black/20">
                        <div className="flex justify-between items-center mb-2">
                          <span className="text-[10px] font-mono text-gray-400 truncate w-32">HASH: {hash}</span>
                          <span className="text-[10px] bg-[#004400] text-[#00ff00] px-1 rounded">{data.peerCount} PEERS</span>
                        </div>
                        <div className="space-y-1">
                          {data.peers.map((peer: any, idx: number) => (
                            <div key={idx} className="flex justify-between text-[9px] font-mono text-gray-500 border-t border-[#222] pt-1">
                              <span>{peer.peerId.substring(0, 12)}...</span>
                              <span>{peer.ip}:{peer.port}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))
                  ) : (
                    <p className="text-[10px] text-gray-600 italic text-center py-4">Tracker is currently idle. No active peers.</p>
                  )}
                </div>
              </div>
            </section>
          </div>

          {/* Logs and Details */}
          <div className="lg:col-span-2 space-y-6">
            <section className="tech-border bg-[#111] flex flex-col h-[600px]">
              <div className="p-4 border-b border-[#333] flex items-center justify-between">
                <div className="flex items-center gap-2 text-gray-400 uppercase text-xs font-bold tracking-widest">
                  <Terminal className="w-4 h-4" />
                  <span>System Logs</span>
                </div>
                <button 
                  onClick={() => setLogs([])}
                  className="text-[10px] uppercase text-gray-500 hover:text-white font-mono"
                >
                  Clear Logs
                </button>
              </div>
              <div className="flex-1 overflow-y-auto p-4 space-y-2 font-mono text-sm scrollbar-thin scrollbar-thumb-[#333]">
                <AnimatePresence initial={false}>
                  {logs.length === 0 ? (
                    <div className="text-gray-600 italic text-center mt-10">No logs to display. Start seeding to begin.</div>
                  ) : (
                    logs.map((log) => (
                      <motion.div
                        key={log.id}
                        initial={{ opacity: 0, x: -10 }}
                        animate={{ opacity: 1, x: 0 }}
                        className={`log-entry ${
                          log.type === "error" ? "border-red-500 text-red-400" :
                          log.type === "success" ? "border-[#00ff00] text-[#00ff00]" :
                          log.type === "warning" ? "border-yellow-500 text-yellow-400" :
                          "border-blue-500 text-blue-400"
                        }`}
                      >
                        <div className="flex justify-between items-start">
                          <span className="opacity-50 text-[10px] mr-2">[{log.timestamp}]</span>
                          <span className="flex-1">{log.message}</span>
                        </div>
                        {log.details && (
                          <div className="mt-2 border border-[#333] bg-black/30 rounded overflow-hidden">
                            {log.details.request && log.details.response ? (
                              <LogDetailsViewer details={log.details} />
                            ) : log.details.fullUrl ? (
                              <div className="p-2 space-y-2">
                                <div className="space-y-1">
                                  <span className="text-[10px] text-gray-500 uppercase block">Raw URL</span>
                                  <code className="text-[10px] text-blue-300 break-all bg-black/50 p-1 rounded block border border-[#222]">
                                    {log.details.fullUrl}
                                  </code>
                                </div>
                                <div className="space-y-1">
                                  <span className="text-[10px] text-gray-500 uppercase block">Parameters & Headers</span>
                                  <pre className="text-[10px] text-gray-400 bg-black/50 p-1 rounded border border-[#222]">
                                    {JSON.stringify({ 
                                      params: log.details.query, 
                                      headers: log.details.headers 
                                    }, null, 2)}
                                  </pre>
                                </div>
                              </div>
                            ) : (
                              <pre className="p-2 text-[10px] overflow-x-auto text-gray-400">
                                {JSON.stringify(log.details, null, 2)}
                              </pre>
                            )}
                          </div>
                        )}
                      </motion.div>
                    ))
                  )}
                </AnimatePresence>
              </div>
            </section>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="tech-border p-4 bg-[#111] flex items-start gap-3">
                <Info className="w-5 h-5 text-blue-400 shrink-0" />
                <div className="text-xs space-y-1">
                  <p className="font-bold uppercase text-blue-400">Protocol Info</p>
                  <p className="text-gray-400">This tool simulates a BitTorrent client by sending HTTP GET requests to the tracker announce URL. It does not actually upload or download data.</p>
                </div>
              </div>
              <div className="tech-border p-4 bg-[#111] flex items-start gap-3">
                <AlertCircle className="w-5 h-5 text-yellow-400 shrink-0" />
                <div className="text-xs space-y-1">
                  <p className="font-bold uppercase text-yellow-400">Usage Warning</p>
                  <p className="text-gray-400">Use responsibly. Excessive or false reporting to private trackers may result in account bans. This is for testing purposes only.</p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
