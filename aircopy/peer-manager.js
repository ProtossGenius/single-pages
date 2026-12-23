/**
 * peer-manager.js - Orchestrator managing multiple PeerConnection instances.
 *
 * Key changes vs original:
 * - No single `this.connection` - uses Map<peerId, PeerConnection>
 * - sendText(peerId, text) requires explicit target
 * - getStatus(peerId) returns per-peer status
 * - Incoming connections automatically create a PeerConnection and add to map
 * - Uses stable peerId from peer-id.js
 *
 * Depends on: peer-id.js, peer-connection.js, file-transfer.js, media-call.js, signal.js, utils.js
 */

class PeerManager {
    constructor(handlers = {}) {
        this.handlers = handlers;
        this.peer = null;
        this.localPeerId = "";
        this.displayName = "匿名用户";
        this.persistentId = "";
        this.localInfo = {
            displayName: this.displayName,
            persistentId: this.persistentId
        };

        /** @type {Map<string, PeerConnection>} */
        this.connections = new Map();

        // File transfer state (managed by FileTransferManager)
        this.fileTransfer = typeof FileTransferManager === "function"
            ? new FileTransferManager({
                onIncomingFileOffer: (offer) => {
                    if (this.handlers.onIncomingFileOffer) {
                        this.handlers.onIncomingFileOffer(offer);
                    } else if (this.fileTransfer && offer && offer.transferId) {
                        this.fileTransfer.acceptIncomingFile(offer.transferId);
                    }
                },
                onTransferProgress: (progress) => {
                    if (this.handlers.onTransferProgress) {
                        this.handlers.onTransferProgress(progress);
                    }
                },
                onFileReceived: (payload) => {
                    if (this.handlers.onFileReceived) {
                        this.handlers.onFileReceived(payload);
                    }
                },
                onError: (error, context) => {
                    this._emitError(error, context);
                }
            })
            : null;

        // Media call state (managed by MediaCallManager)
        this.mediaCallManager = typeof MediaCallManager === "function"
            ? new MediaCallManager(null, {
                onIncomingCall: (info) => {
                    if (this.handlers.onIncomingCall) {
                        this.handlers.onIncomingCall(info);
                    }
                },
                onLocalStream: (stream, info) => {
                    if (this.handlers.onLocalStream) {
                        this.handlers.onLocalStream(stream, info);
                    }
                },
                onRemoteStream: (stream, info) => {
                    if (this.handlers.onRemoteStream) {
                        this.handlers.onRemoteStream(stream, info);
                    }
                },
                onCallState: (state) => {
                    if (this.handlers.onCallState) {
                        this.handlers.onCallState(state);
                    }
                },
                onError: (error, context) => {
                    this._emitError(error, context);
                }
            }, this.localInfo)
            : null;
    }

    async init(displayName) {
        this.setDisplayName(displayName || "匿名用户");
        this.destroy();

        const storedPeerId = getOrCreatePeerId();

        return new Promise((resolve, reject) => {
            const peer = new Peer(storedPeerId, {
                debug: 1,
                secure: true,
                host: "0.peerjs.com",
                port: 443,
                path: "/"
            });
            this.peer = peer;

            let ready = false;
            peer.on("open", (id) => {
                ready = true;
                this.localPeerId = id;
                if (this.mediaCallManager) {
                    this.mediaCallManager.setPeer(peer);
                }
                if (this.handlers.onLocalId) {
                    this.handlers.onLocalId(id);
                }
                resolve(id);
            });

            peer.on("connection", (conn) => {
                this._onIncomingConnection(conn);
            });

            peer.on("call", (call) => {
                this._onIncomingCall(call);
            });

            peer.on("error", (error) => {
                if (!ready) {
                    reject(error);
                }
                this._emitError(error, {
                    source: "peer",
                    code: "peer-error",
                    phase: ready ? "runtime" : "init"
                });
            });

            peer.on("disconnected", () => {
                if (this.handlers.onStateChange) {
                    this.handlers.onStateChange("disconnected");
                }
            });
        });
    }

    connect(targetPeerId, options) {
        options = options || {};
        if (!this.peer || !this.localPeerId) {
            throw new Error("Peer 尚未初始化完成。");
        }
        const remoteId = String(targetPeerId || "").trim();
        if (!remoteId) {
            throw new Error("目标 peerId 为空。");
        }
        if (remoteId === this.localPeerId) {
            throw new Error("不能连接到自己。");
        }

        const existing = this.connections.get(remoteId);
        if (!options.force && existing && existing.isOpen()) {
            return {
                reused: true,
                peerId: remoteId,
                peerName: existing.remoteDisplayName,
                peerPersistentId: existing.remotePersistentId
            };
        }

        // Close existing connection if forcing reconnect
        if (existing) {
            existing.close();
            this.connections.delete(remoteId);
        }

        const conn = this.peer.connect(remoteId, {
            reliable: true,
            metadata: {
                name: this.displayName,
                pid: this.persistentId
            }
        });

        this._attachConnection(conn, false);
        return {
            reused: false,
            peerId: remoteId
        };
    }

    disconnect(peerId) {
        const id = String(peerId || "").trim();
        const pc = this.connections.get(id);
        if (pc) {
            pc.close();
            this.connections.delete(id);
        }
    }

    destroy() {
        // Close all connections
        for (const [id, pc] of this.connections) {
            pc.close();
        }
        this.connections.clear();

        // Cleanup media call
        if (this.mediaCallManager) {
            this.mediaCallManager.hangup();
            this.mediaCallManager.setPeer(null);
        }

        // Cleanup file transfers
        if (this.fileTransfer) {
            this.fileTransfer.resetAll();
        }

        if (this.peer) {
            this.peer.destroy();
            this.peer = null;
        }
        this.localPeerId = "";
    }

    // ── Query methods ──

    getConnection(peerId) {
        return this.connections.get(String(peerId || "").trim()) || null;
    }

    getConnectionByPersistentId(pid) {
        const normalizedPid = String(pid || "").trim();
        if (!normalizedPid) {
            return null;
        }
        for (const [, pc] of this.connections) {
            if (pc.remotePersistentId === normalizedPid) {
                return pc;
            }
        }
        return null;
    }

    getAllConnections() {
        return Array.from(this.connections.values());
    }

    getStatus(peerId) {
        const pc = this.getConnection(peerId);
        if (!pc || !pc.isOpen()) {
            return "offline";
        }
        return pc.status;
    }

    isPeerConnected(targetPeerId) {
        const pc = this.getConnection(targetPeerId);
        return Boolean(pc && pc.isOpen());
    }

    hasAnyConnection() {
        for (const [, pc] of this.connections) {
            if (pc.isOpen()) {
                return true;
            }
        }
        return false;
    }

    isSignalingConnected() {
        return Boolean(
            this.peer
            && !this.peer.destroyed
            && !this.peer.disconnected
            && this.localPeerId
        );
    }

    // ── Delegating methods ──

    sendText(peerId, text) {
        const pc = this._getConnectionOrThrow(peerId);
        pc.sendText(text);
    }

    sendStructured(peerId, type, payload) {
        const pc = this._getConnectionOrThrow(peerId);
        pc.sendStructured(type, payload);
    }

    async sendFile(peerId, file, options) {
        const pc = this._getConnectionOrThrow(peerId);
        if (!this.fileTransfer) {
            throw new Error("文件传输模块未初始化。");
        }
        return this.fileTransfer.sendFile(pc, file, options);
    }

    acceptIncomingFile(transferId, options) {
        if (!this.fileTransfer) {
            throw new Error("文件传输模块未初始化。");
        }
        this.fileTransfer.acceptIncomingFile(transferId, options);
    }

    rejectIncomingFile(transferId, reason) {
        if (!this.fileTransfer) {
            return;
        }
        this.fileTransfer.rejectIncomingFile(transferId, reason);
    }

    setIncomingFileWritable(transferId, writable) {
        if (!this.fileTransfer) {
            return;
        }
        this.fileTransfer.setIncomingFileWritable(transferId, writable);
    }

    async startVideoCall(peerId, options) {
        if (!this.mediaCallManager) {
            throw new Error("视频通话模块未初始化。");
        }
        const pc = this._getConnectionOrThrow(peerId);
        const info = await this.mediaCallManager.startCall(pc, options);
        pc.sendStructured("media-state", {
            state: "active",
            sourceMode: info && info.sourceMode ? info.sourceMode : "camera",
            hasVideoTrack: Boolean(info && info.hasVideoTrack)
        });
        return info;
    }

    async acceptIncomingCall(options) {
        if (!this.mediaCallManager) {
            throw new Error("视频通话模块未初始化。");
        }
        const info = await this.mediaCallManager.acceptCall(options);
        const activePeerId = this.mediaCallManager && this.mediaCallManager.activePeerId
            ? String(this.mediaCallManager.activePeerId)
            : "";
        const pc = activePeerId ? this.getConnection(activePeerId) : null;
        if (pc && pc.isOpen()) {
            pc.sendStructured("media-state", {
                state: "active",
                sourceMode: info && info.sourceMode ? info.sourceMode : "camera",
                hasVideoTrack: Boolean(info && info.hasVideoTrack)
            });
        }
        return info;
    }

    rejectIncomingCall() {
        if (this.mediaCallManager) {
            this.mediaCallManager.rejectCall();
        }
    }

    hangupVideoCall(options) {
        const activePeerId = this.mediaCallManager && this.mediaCallManager.activePeerId
            ? String(this.mediaCallManager.activePeerId)
            : "";
        const pc = activePeerId ? this.getConnection(activePeerId) : null;
        if (pc && pc.isOpen()) {
            pc.sendStructured("media-state", {
                state: "idle",
                sourceMode: "audio",
                hasVideoTrack: false
            });
        }
        if (this.mediaCallManager) {
            this.mediaCallManager.hangup(options);
        }
    }

    setDisplayName(name) {
        this.displayName = name || "匿名用户";
        this.localInfo.displayName = this.displayName;
        for (const [, pc] of this.connections) {
            pc.localInfo.displayName = this.displayName;
        }
    }

    setPersistentId(id) {
        this.persistentId = String(id || "").trim();
        this.localInfo.persistentId = this.persistentId;
        for (const [, pc] of this.connections) {
            pc.localInfo.persistentId = this.persistentId;
        }
    }

    // ── Internal ──

    _getConnectionOrThrow(peerId) {
        const id = String(peerId || "").trim();
        const pc = this.connections.get(id);
        if (!pc || !pc.isOpen()) {
            throw new Error("连接未建立。");
        }
        return pc;
    }

    _onIncomingConnection(conn) {
        if (!conn) {
            return;
        }
        this._attachConnection(conn, true);
    }

    _attachConnection(conn, isIncoming) {
        if (!conn) {
            return null;
        }
        const peerId = String(conn.peer || "").trim();
        if (!peerId) {
            return null;
        }

        const existing = this.connections.get(peerId);
        if (existing) {
            existing.close();
            this.connections.delete(peerId);
        }

        const self = this;
        let pc = null;
        const isCurrentPc = () => self.connections.get(peerId) === pc;

        const handlers = {
            onMessage: function(msg) {
                if (!isCurrentPc()) {
                    return;
                }
                if (self.handlers.onMessage) {
                    self.handlers.onMessage(msg);
                }
            },
            onHeartbeat: function(info) {
                if (!isCurrentPc()) {
                    return;
                }
                if (self.handlers.onHeartbeat) {
                    self.handlers.onHeartbeat(info);
                }
            },
            onPeerStatusChange: function(payload) {
                if (!isCurrentPc()) {
                    return;
                }
                if (self.handlers.onHeartbeatStatus) {
                    self.handlers.onHeartbeatStatus(payload);
                }
            },
            onTransferPayload: function(payload, connWrapper) {
                if (!isCurrentPc()) {
                    return;
                }
                if (self.fileTransfer) {
                    self.fileTransfer.onTransferPayload(payload, connWrapper);
                }
            },
            onCallHangup: function(connWrapper) {
                if (!isCurrentPc()) {
                    return;
                }
                if (self.mediaCallManager) {
                    const activePeerId = self.mediaCallManager.activePeerId
                        ? String(self.mediaCallManager.activePeerId).trim()
                        : "";
                    if (!activePeerId || activePeerId === connWrapper.peerId) {
                        self.mediaCallManager.hangup({ notifyPeer: false });
                    }
                }
            },
            onStructuredPayload: function(payload, connWrapper) {
                if (!isCurrentPc()) {
                    return false;
                }
                if (self.handlers.onStructuredPayload) {
                    return self.handlers.onStructuredPayload(payload, connWrapper);
                }
                return false;
            },
            onConnectionClosed: function(info) {
                if (!isCurrentPc()) {
                    return;
                }
                const closedPeerId = info && info.peerId ? String(info.peerId) : peerId;
                self.connections.delete(closedPeerId);

                // Cleanup file transfers for this peer
                if (self.fileTransfer) {
                    self.fileTransfer.onPeerDisconnected(closedPeerId);
                }

                // Cleanup media call if it was with this peer
                if (self.mediaCallManager) {
                    self.mediaCallManager.onPeerDisconnected(closedPeerId);
                }

                const closeError = self._createManagedError(info && info.error ? info.error : null, {
                    source: info && info.source ? info.source : "connection",
                    code: info && info.code ? info.code : "closed",
                    phase: "runtime",
                    peerId: closedPeerId,
                    reason: info && info.reason ? info.reason : "连接已断开",
                    handledByConnectionClose: Boolean(info && info.reportError)
                });

                if (info && info.reportError && self.handlers.onError) {
                    self.handlers.onError(closeError);
                }

                if (self.handlers.onConnectionClosed) {
                    self.handlers.onConnectionClosed({
                        reason: info && info.reason ? info.reason : "连接已断开",
                        peerId: closedPeerId,
                        error: closeError
                    });
                }
            }
        };

        pc = new PeerConnection(peerId, conn, handlers, this.localInfo);
        this.connections.set(peerId, pc);

        conn.on("open", () => {
            if (!isCurrentPc()) {
                return;
            }
            pc.installHealthWatch();
            pc.sendHello();
            pc.startHeartbeat();

            if (self.handlers.onConnected) {
                self.handlers.onConnected({
                    peerId,
                    isIncoming,
                    peerName: (conn.metadata && conn.metadata.name) ? String(conn.metadata.name) : "",
                    peerPersistentId: isIncoming && conn.metadata && conn.metadata.pid ? String(conn.metadata.pid) : ""
                });
            }
        });

        conn.on("data", function(payload) {
            if (!isCurrentPc()) {
                return;
            }
            pc.onData(payload);
        });

        conn.on("close", function() {
            if (!isCurrentPc()) {
                return;
            }
            pc._handleConnectionClosed("连接已断开", {
                source: "data",
                code: "closed"
            });
        });

        conn.on("error", function(error) {
            if (!isCurrentPc()) {
                return;
            }
            self._emitError(error, {
                source: "data",
                code: "connection-error",
                peerId: peerId,
                phase: "runtime"
            });
        });

        return pc;
    }

    _onIncomingCall(call) {
        if (!call) {
            return;
        }
        if (this.mediaCallManager) {
            this.mediaCallManager.onIncomingCall(call);
        }
    }

    _emitError(error, context) {
        context = context || {};
        const managedError = this._createManagedError(error, context);
        if (this.handlers.onError) {
            this.handlers.onError(managedError);
        }
        return managedError;
    }

    _createManagedError(error, context) {
        context = context || {};
        const fallbackMessage = context.reason || context.message || "未知错误";
        const message = this._getErrorMessage(error, fallbackMessage);
        const managedError = new Error(message);
        managedError.name = error && error.name ? String(error.name) : "Error";
        managedError.source = context.source ? String(context.source) : "peer";
        managedError.code = context.code ? String(context.code) : "";
        managedError.phase = context.phase ? String(context.phase) : "";
        managedError.peerId = context.peerId ? String(context.peerId) : "";
        managedError.reason = context.reason ? String(context.reason) : message;
        managedError.recoverable = context.recoverable !== false;
        managedError.handledByConnectionClose = Boolean(context.handledByConnectionClose);
        managedError.raw = error || null;
        return managedError;
    }

    _getErrorMessage(error, fallbackMessage) {
        if (!error) {
            return String(fallbackMessage || "未知错误");
        }
        if (typeof error === "string") {
            return error;
        }
        if (error.message) {
            return String(error.message);
        }
        if (error.name) {
            return String(error.name);
        }
        try {
            return JSON.stringify(error);
        } catch (_error) {
            return String(fallbackMessage || error);
        }
    }
}
