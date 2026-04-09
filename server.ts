import express from "express";
import { createServer as createViteServer } from "vite";
import path from "path";
import axios from "axios";
import bencode from "bencode";
import { Buffer } from "buffer";
import crypto from "crypto";
import http from "http";
import https from "https";
import zlib from "zlib";
import { URL } from "url";

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());

  // --- Virtual Tracker Logic ---
  interface TrackerPeer {
    peerId: string;
    ip: string;
    port: number;
    lastAnnounce: number;
  }

  const trackerStore = new Map<string, TrackerPeer[]>();
  const serverLogs: any[] = [];

  const addServerLog = (message: string, type: string = "info", details?: any) => {
    serverLogs.push({
      id: Math.random().toString(36).substring(2, 11),
      timestamp: new Date().toISOString(),
      message,
      type,
      details
    });
    if (serverLogs.length > 100) serverLogs.shift();
  };

  // Cleanup old peers every minute
  setInterval(() => {
    const now = Date.now();
    for (const [infoHash, peers] of trackerStore.entries()) {
      const activePeers = peers.filter(p => now - p.lastAnnounce < 3600000); // 1 hour timeout
      if (activePeers.length === 0) {
        trackerStore.delete(infoHash);
      } else {
        trackerStore.set(infoHash, activePeers);
      }
    }
  }, 60000);

  // Virtual Tracker Announce Endpoint
  app.get("/announce", (req, res) => {
    const { info_hash, peer_id, port, event, ip } = req.query;
    const fullUrl = `${req.protocol}://${req.get('host')}${req.originalUrl}`;
    const clientIp = (ip as string) || req.ip || "127.0.0.1";

    addServerLog(`Announce from ${clientIp}`, "info", {
      fullUrl,
      ip: clientIp,
      query: req.query,
      headers: req.headers
    });

    if (!info_hash || !peer_id || !port) {
      addServerLog(`Announce failed: missing parameters`, "warning", { query: req.query });
      return res.status(400).send(bencode.encode({ "failure reason": "missing required parameters" }));
    }

    // info_hash and peer_id are raw bytes in BitTorrent protocol.
    // Express query parser might treat them as strings.
    const getRawBuffer = (val: any): Buffer => {
      if (Buffer.isBuffer(val)) return val;
      if (typeof val === 'string') return Buffer.from(val, 'binary');
      return Buffer.from(String(val));
    };

    const infoHashBuf = getRawBuffer(info_hash);
    const peerIdBuf = getRawBuffer(peer_id);
    
    const infoHashStr = infoHashBuf.toString("hex");
    const peerIdStr = peerIdBuf.toString("utf-8");
    const peerPort = parseInt(port as string);

    let peers = trackerStore.get(infoHashStr) || [];

    if (event === "stopped") {
      peers = peers.filter(p => p.peerId !== peerIdStr);
    } else {
      const existingPeerIndex = peers.findIndex(p => p.peerId === peerIdStr);
      const peerData: TrackerPeer = {
        peerId: peerIdStr,
        ip: clientIp,
        port: peerPort,
        lastAnnounce: Date.now()
      };

      if (existingPeerIndex >= 0) {
        peers[existingPeerIndex] = peerData;
      } else {
        peers.push(peerData);
      }
    }

    trackerStore.set(infoHashStr, peers);

    // Prepare response
    const isCompact = req.query.compact === "1";
    let peersData: any;

    if (isCompact) {
      // Compact mode: 6 bytes per peer (4 bytes IP + 2 bytes Port)
      const buffer = Buffer.alloc(peers.length * 6);
      peers.forEach((p, i) => {
        const ipParts = p.ip.split('.').map(Number);
        if (ipParts.length === 4) {
          for (let j = 0; j < 4; j++) {
            buffer[i * 6 + j] = ipParts[j];
          }
          buffer.writeUInt16BE(p.port, i * 6 + 4);
        }
      });
      peersData = buffer;
    } else {
      // Non-compact mode: list of dictionaries
      peersData = peers.map(p => ({
        "peer id": p.peerId,
        "ip": p.ip,
        "port": p.port
      }));
    }

    const responseData = {
      interval: 1800,
      "complete": peers.length,
      "incomplete": 0,
      "peers": peersData
    };

    try {
      const encodedResponse = bencode.encode(responseData);
      console.log(`Sending bencoded response (${encodedResponse.length} bytes): ${encodedResponse.toString('hex').substring(0, 40)}...`);
      
      res.status(200);
      res.setHeader("Content-Type", "application/x-bittorrent");
      res.end(encodedResponse);
      
      addServerLog(`Announce successful for hash ${infoHashStr.substring(0, 8)}... (${isCompact ? 'compact' : 'normal'})`, "success", {
        infoHash: infoHashStr,
        peerId: peerIdStr,
        event: event || "periodic",
        responseSize: encodedResponse.length
      });
    } catch (encodeError: any) {
      console.error("Bencode encoding failed:", encodeError);
      const failureResponse = bencode.encode({ "failure reason": `Server encoding error: ${encodeError.message}` });
      res.status(500).setHeader("Content-Type", "application/x-bittorrent").end(failureResponse);
      
      addServerLog(`Announce encoding failed`, "error", { error: encodeError.message });
    }
  });

  // API to get tracker stats for UI
  app.get("/api/tracker-stats", (req, res) => {
    const stats: any = {};
    trackerStore.forEach((peers, infoHash) => {
      stats[infoHash] = {
        peerCount: peers.length,
        peers: peers.map(p => ({ peerId: p.peerId, ip: p.ip, port: p.port, lastSeen: new Date(p.lastAnnounce).toISOString() }))
      };
    });
    res.json(stats);
  });

  app.get("/api/server-logs", (req, res) => {
    res.json(serverLogs);
  });

  // API to proxy announce requests (Keep existing for testing against real trackers)
  app.post("/api/announce", async (req, res) => {
    const { 
      trackerUrl, infoHash, peerId, port, uploaded, downloaded, left, event,
      passkey, key, numwant, compact, no_peer_id, supportcrypto, corrupt, redundant, userAgent,
      customHeaders, salt, autoCalculateKey
    } = req.body;

    if (!trackerUrl || !infoHash || !peerId) {
      return res.status(400).json({ error: "Missing required parameters" });
    }

    try {
      let targetUrl = trackerUrl;
      
      // Parse custom headers
      const headers: Record<string, string> = {
        "User-Agent": userAgent || "qBittorrent/5.1.4",
        "Accept-Encoding": "gzip",
        "Connection": "close"
      };
      
      if (customHeaders) {
        customHeaders.split('\n').forEach((line: string) => {
          const colonIndex = line.indexOf(':');
          if (colonIndex > 0) {
            const key = line.substring(0, colonIndex).trim();
            const value = line.substring(colonIndex + 1).trim();
            if (key) {
              headers[key] = value;
            }
          }
        });
      }
      
      // Robust local loopback detection
      const hostHeader = req.get('host');
      const isLocal = (hostHeader && trackerUrl.includes(hostHeader)) || 
                      (process.env.APP_URL && trackerUrl.startsWith(process.env.APP_URL.replace(/\/$/, '')));

      if (isLocal) {
        // Use internal localhost to bypass proxy/SSL issues
        const urlObj = new URL(trackerUrl);
        targetUrl = `http://localhost:3000${urlObj.pathname}${urlObj.search}`;
      } else {
        // For external trackers, ensure the Host header matches the target
        try {
          const urlObj = new URL(trackerUrl);
          headers["Host"] = urlObj.host;
        } catch (e) {
          // Ignore URL parsing errors
        }
      }

      // Convert hex infoHash to bytes
      const infoHashBuffer = Buffer.from(infoHash, "hex");
      if (infoHashBuffer.length !== 20) {
        return res.status(400).json({ error: "Invalid Info Hash length. Must be 40 hex characters (20 bytes)." });
      }

      // Manual URL encoding for info_hash and peer_id
      // Standard: unreserved characters (a-z, A-Z, 0-9, '-', '.', '_', '~') are sent as-is
      const encodeBytes = (buf: Buffer) => {
        return Array.from(buf)
          .map((b) => {
            if (
              (b >= 48 && b <= 57) || // 0-9
              (b >= 65 && b <= 90) || // A-Z
              (b >= 97 && b <= 122) || // a-z
              b === 42 || b === 45 || b === 46 || b === 95 || b === 126 // * - . _ ~
            ) {
              return String.fromCharCode(b);
            }
            return "%" + b.toString(16).padStart(2, "0");
          })
          .join("");
      };

      const encodedInfoHash = encodeBytes(infoHashBuffer);
      const encodedPeerId = encodeBytes(Buffer.from(peerId));

      // Calculate key if requested: key = HMAC-SHA1(passkey, info_hash + salt)[:8].upper()
      let finalKey = key;
      if (autoCalculateKey && passkey && infoHash) {
        const hmac = crypto.createHmac('sha1', passkey);
        hmac.update(infoHash + (salt || ""));
        finalKey = hmac.digest('hex').substring(0, 8).toUpperCase();
      }

      // Build query string in strict order requested by user
      const queryParts: string[] = [];
      
      if (passkey) queryParts.push(`passkey=${passkey}`);
      queryParts.push(`info_hash=${encodedInfoHash}`);
      queryParts.push(`peer_id=${encodedPeerId}`);
      queryParts.push(`port=${port.toString()}`);
      queryParts.push(`uploaded=${uploaded.toString()}`);
      queryParts.push(`downloaded=${downloaded.toString()}`);
      queryParts.push(`left=${left.toString()}`);
      queryParts.push(`corrupt=${(corrupt || 0).toString()}`);
      if (finalKey) queryParts.push(`key=${finalKey}`);
      if (event) queryParts.push(`event=${event}`);
      queryParts.push(`numwant=${(numwant || 200).toString()}`);
      queryParts.push(`compact=${compact ? "1" : "0"}`);
      queryParts.push(`no_peer_id=${no_peer_id ? "1" : "0"}`);
      queryParts.push(`supportcrypto=${supportcrypto ? "1" : "0"}`);
      queryParts.push(`redundant=${(redundant || 0).toString()}`);

      const baseUrl = targetUrl.split("?")[0];
      const fullUrl = `${baseUrl}?${queryParts.join("&")}`;

      const requestMetadata = {
        fullUrl: fullUrl.replace("http://localhost:3000", trackerUrl.split('/announce')[0]), 
        params: {
          passkey,
          info_hash: infoHash,
          peer_id: peerId,
          port,
          uploaded,
          downloaded,
          left,
          corrupt,
          key: finalKey,
          event,
          numwant,
          compact,
          no_peer_id,
          supportcrypto,
          redundant
        },
        headers,
        timestamp: new Date().toISOString()
      };

      console.log(`Announcing to: ${fullUrl}`);

      // Use native http/https to have absolute control over headers and prevent axios defaults
      const urlObj = new URL(fullUrl);
      const requestModule = urlObj.protocol === "https:" ? https : http;

      const trackerRequest = new Promise<{ status: number; headers: any; data: Buffer }>((resolve, reject) => {
        const options = {
          headers,
          timeout: 10000,
          rejectUnauthorized: false, // Bypass some TLS/SSL issues with certain firewalls
        };
        const req = requestModule.get(fullUrl, options, (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk) => chunks.push(chunk));
          res.on("end", () => {
            let buffer = Buffer.concat(chunks);
            // Handle gzip if present
            if (res.headers["content-encoding"] === "gzip") {
              try {
                buffer = zlib.gunzipSync(buffer);
              } catch (e) {
                console.error("Gzip decompression failed", e);
              }
            }
            resolve({
              status: res.statusCode || 200,
              headers: res.headers,
              data: buffer,
            });
          });
        });

        req.on("error", (err) => reject(err));
        req.on("timeout", () => {
          req.destroy();
          reject(new Error("Tracker request timed out"));
        });
      });

      const response = await trackerRequest;
      const responseBuffer = response.data;
      
      // Check if response is JSON (starts with {)
      if (responseBuffer[0] === 123) {
        try {
          const jsonError = JSON.parse(responseBuffer.toString());
          return res.status(response.status).json({
            error: "Tracker returned JSON instead of Bencode",
            details: jsonError,
            request: requestMetadata
          });
        } catch (e) {
          // Not valid JSON either, fall through
        }
      }

      let decoded;
      try {
        decoded = bencode.decode(responseBuffer);
      } catch (decodeError: any) {
        return res.status(500).json({
          error: "Failed to decode Tracker response (Bencode error)",
          details: decodeError.message,
          rawResponse: responseBuffer.toString('hex').substring(0, 100),
          request: requestMetadata
        });
      }
      
      // Convert buffers in decoded object to strings/hex for JSON response
      const sanitize = (obj: any): any => {
        if (Buffer.isBuffer(obj)) {
          return obj.toString("utf-8");
        }
        if (Array.isArray(obj)) {
          return obj.map(sanitize);
        }
        if (typeof obj === "object" && obj !== null) {
          const newObj: any = {};
          for (const key in obj) {
            const val = obj[key];
            const newKey = Buffer.isBuffer(key) ? (key as any).toString("utf-8") : key;
            newObj[newKey] = sanitize(val);
          }
          return newObj;
        }
        return obj;
      };

      res.json({
        request: requestMetadata,
        response: sanitize(decoded)
      });
    } catch (error: any) {
      console.error("Tracker error:", error.message);
      
      const requestMetadata = {
        trackerUrl,
        infoHash,
        peerId,
        timestamp: new Date().toISOString()
      };

      res.status(500).json({ 
        error: "Tracker request failed", 
        details: error.message,
        request: requestMetadata,
        response: error.response?.data ? error.response.data.toString() : null
      });
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
