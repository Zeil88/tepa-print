/**
 * TePa-Print Shared Synchronization, File Storage & Notification Engine
 * Supports BOTH:
 *  1) Multi-device LAN Server mode (server.ps1 -> /api/state, /api/orders, /api/upload)
 *  2) Standalone Browser mode (localStorage + IndexedDB + BroadcastChannel)
 */
(function (global) {
  "use strict";

  const SUPABASE_URL = "https://dyvlciyjvijppnsevxzb.supabase.co";
  const SUPABASE_ANON_KEY = "sb_publishable_jMrmxvmRg_BchaOylSs49A_Rd-7UOwZ";

  const STORAGE_KEY = "tepa_print_v6_state";
  const CHANNEL_NAME = "tepa_print_v6_channel";
  const AUTH_SESSION_KEY = "tepa_print_shop_auth_session";
  const AUTH_REMEMBER_KEY = "tepa_print_shop_auth_remember";
  const IDB_NAME = "TePaPrintFilesDB";
  const IDB_STORE = "files";

  const SHOPS = {
    alkim: {
      key: "alkim",
      name: "Alkim Printing Services",
      shortName: "Alkim",
      logo: "assets/Alkims.jpg",
      location: "Lapasan, CDO (Across USTP Gate)",
      gmail: "alkimprinting.ustp@gmail.com",
      defaultUsername: "alkim"
    },
    gcl: {
      key: "gcl",
      name: "GCL Printing USTP",
      shortName: "GCL",
      logo: "assets/GCL.jpg",
      location: "USTP Building 28, Inside Campus",
      gmail: "gclprinting.ustp@gmail.com",
      defaultUsername: "gcl"
    }
  };

  const SHOP_INFO = {
    id: "alkim",
    name: "Alkim Printing Services",
    branch: "Lapasan, Cagayan de Oro (near USTP Gate)",
    hours: "7:30 AM – 7:00 PM",
    gmail: "alkimprinting.ustp@gmail.com",
    fbPage: "Alkim Printing Services — USTP Lapasan",
    defaultUsername: "alkim"
  };

  const SERVICES = [
    { label: "Doc Print (Short/A4)", price: 2, unit: "pg" },
    { label: "Doc Print (Long)", price: 3, unit: "pg" },
    { label: "Colored Print", price: 5, unit: "pg" },
    { label: "A3 Blueprint / Poster", price: 15, unit: "pg" },
    { label: "Xerox / Photocopy", price: 2, unit: "pg" },
    { label: "Photo / ID Package", price: 50, unit: "set" },
    { label: "Book Binding", price: 80, unit: "book" }
  ];

  const RUSH_FEE = 10;

  let channel = null;
  try {
    channel = new BroadcastChannel(CHANNEL_NAME);
  } catch (e) {
    channel = null;
  }

  let supabaseClient = null;
  let cloudEnabled = false;
  let realtimeChannel = null;
  let cloudPollTimer = null;
  let cloudMutationInFlight = 0;
  let cloudPollPauseUntil = 0;
  let knownOrderIds = new Set();
  let serverMode = false;
  let serverLanUrl = "";
  let lastKnownVersion = 0;
  let cachedState = null;
  let listeners = [];
  let pollTimer = null;

  function getTodayDateStr() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function getYesterdayDateStr() {
    const d = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function defaultShopStatuses() {
    return {
      alkim: { status: "open", customMessage: "" },
      gcl: { status: "open", customMessage: "" }
    };
  }

  function getDefaultState() {
    return {
      version: 1,
      nextTicket: 1,
      shopNextTicket: { alkim: 1, gcl: 1 },
      shopStatuses: defaultShopStatuses(),
      auditLog: [],
      items: []
    };
  }

  function formatTicketNum(num) {
    return "#" + String(num).padStart(3, "0");
  }

  function getCurrentTimestamp() {
    return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  function formatFileSize(bytes) {
    const b = Number(bytes || 0);
    if (b < 1024) return b + " B";
    if (b < 1024 * 1024) return (b / 1024).toFixed(1) + " KB";
    return (b / (1024 * 1024)).toFixed(2) + " MB";
  }

  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  // =========================================================================
  // INDEXEDDB FILE STORAGE (FOR STANDALONE / OFFLINE BROWSER SYNC)
  // =========================================================================
  function openFileDB() {
    return new Promise((resolve, reject) => {
      if (!global.indexedDB) {
        reject(new Error("IndexedDB not supported"));
        return;
      }
      const req = global.indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = function (e) {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: "id" });
        }
      };
      req.onsuccess = function (e) {
        resolve(e.target.result);
      };
      req.onerror = function (e) {
        reject(e.target.error);
      };
    });
  }

  async function saveFileToIDB(fileRecord) {
    const db = await openFileDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put(fileRecord);
      tx.oncomplete = () => resolve(true);
      tx.onerror = (e) => reject(e.target.error);
    });
  }

  async function getFileFromIDB(fileId) {
    const db = await openFileDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(fileId);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = (e) => reject(e.target.error);
    });
  }

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || "");
        const commaIdx = result.indexOf(",");
        resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
      };
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }

  /**
   * Upload a File object: uses LAN server /api/upload when connected,
   * and ALSO caches in IndexedDB for instant same-browser preview.
   */
  async function uploadFile(file) {
    if (!file) return null;
    const fileId = "file_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7);
    const meta = {
      id: fileId,
      name: file.name,
      size: file.size,
      type: file.type || "application/octet-stream",
      url: null
    };

    // Always try saving to IndexedDB so same-browser tabs work immediately
    try {
      await saveFileToIDB({
        id: fileId,
        name: file.name,
        size: file.size,
        type: meta.type,
        blob: file,
        uploadedAt: Date.now()
      });
    } catch (err) {
      console.warn("IndexedDB file save fallback warning:", err);
    }

    // Cloud Storage (Supabase 'tepa-files' bucket)
    if (cloudEnabled && supabaseClient) {
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
      const storagePath = `${Date.now()}_${safeName}`;
      const { error } = await supabaseClient.storage
        .from("tepa-files")
        .upload(storagePath, file, { upsert: true, contentType: meta.type });
      if (error) {
        throw new Error("Cloud file upload failed: " + error.message);
      }
      const { data: pubData } = supabaseClient.storage.from("tepa-files").getPublicUrl(storagePath);
      meta.url = pubData && pubData.publicUrl ? pubData.publicUrl : null;
      return meta;
    }

    // If LAN Server is active, upload raw binary bytes directly to disk
    if (serverMode) {
      const res = await fetch("/api/upload", {
        method: "POST",
        headers: {
          "Content-Type": meta.type,
          "X-File-Id": fileId,
          "X-File-Name": encodeURIComponent(file.name),
          "X-File-Type": meta.type
        },
        body: file
      });
      if (!res.ok) {
        throw new Error("Server file upload failed (" + res.status + ")");
      }
      const uploaded = await res.json();
      meta.id = uploaded.id || fileId;
      meta.url = uploaded.url || "/api/files/" + meta.id;
    }

    return meta;
  }

  /**
   * Resolve a downloadable/previewable URL for an uploaded file metadata object.
   */
  async function getFileObjectUrl(fileMeta) {
    if (!fileMeta) return null;
    if (fileMeta.url) {
      return fileMeta.url;
    }
    try {
      const rec = await getFileFromIDB(fileMeta.id);
      if (rec && rec.blob) {
        return URL.createObjectURL(rec.blob);
      }
    } catch (err) {
      console.warn("IndexedDB read error:", err);
    }
    return null;
  }

  // =========================================================================
  // STATE PERSISTENCE & MULTI-TAB / MULTI-DEVICE SYNC
  // =========================================================================
  function loadLocalState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (!parsed.items) parsed.items = [];
        if (!parsed.auditLog) parsed.auditLog = [];
        if (!parsed.shopStatuses) parsed.shopStatuses = defaultShopStatuses();
        if (!parsed.ownerCredentials) {
          parsed.ownerCredentials = {
            username: SHOP_INFO.defaultUsername,
            password: SHOP_INFO.defaultPassword
          };
        }
        return parsed;
      }
    } catch (e) {
      console.warn("Local storage load error:", e);
    }
    const def = getDefaultState();
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(def));
    } catch (e) {}
    return def;
  }

  function saveLocalState(state) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      console.warn("Local storage save error:", e);
    }
  }

  function notifyListeners(eventType, payload) {
    listeners.forEach((fn) => {
      try {
        fn(cachedState, eventType, payload);
      } catch (err) {
        console.error("TePaSync listener error:", err);
      }
    });
  }

  async function detectServer() {
    if (global.location.protocol === "file:") {
      serverMode = false;
      return false;
    }
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 1200);
      const res = await fetch("/api/health", { signal: controller.signal, cache: "no-store" });
      clearTimeout(timeout);
      if (res.ok) {
        const info = await res.json();
        if (info && info.ok) {
          serverMode = true;
          serverLanUrl = info.lanUrl || global.location.origin;
          return true;
        }
      }
    } catch (e) {
      serverMode = false;
    }
    return false;
  }

  async function fetchServerState() {
    if (!serverMode) return cachedState;
    try {
      const res = await fetch("/api/state", { cache: "no-store" });
      if (!res.ok) return cachedState;
      const remote = await res.json();
      if (!remote || !Array.isArray(remote.items)) return cachedState;

      const prevItems = cachedState ? cachedState.items || [] : [];
      const prevIds = new Set(prevItems.map((i) => i.id));
      const incoming = remote.items.filter((i) => !prevIds.has(i.id) && i.status !== "Completed");

      const changed = !cachedState || remote.version !== lastKnownVersion || JSON.stringify(remote) !== JSON.stringify(cachedState);
      cachedState = remote;
      lastKnownVersion = remote.version || Date.now();
      saveLocalState(remote);

      if (changed) {
        if (incoming.length > 0 && prevItems.length > 0) {
          incoming.forEach((order) => notifyListeners("NEW_ORDER", order));
        } else {
          notifyListeners("SYNC", null);
        }
      }
      return cachedState;
    } catch (err) {
      return cachedState;
    }
  }

  // =========================================================================
  // SUPABASE CLOUD SYNC, REALTIME, SHOP STATUS & INQUIRIES
  // =========================================================================
  function loadSupabaseSdk() {
    if (global.supabase && typeof global.supabase.createClient === "function") {
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      try {
        const script = document.createElement("script");
        script.src = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2";
        script.async = true;
        const timer = setTimeout(() => resolve(false), 4500);
        script.onload = () => {
          clearTimeout(timer);
          resolve(Boolean(global.supabase && typeof global.supabase.createClient === "function"));
        };
        script.onerror = () => {
          clearTimeout(timer);
          resolve(false);
        };
        document.head.appendChild(script);
      } catch (e) {
        resolve(false);
      }
    });
  }

  function packFileMeta(order) {
    if (!order || (!order.file && !order.receipt && !order.paymentStatus)) return null;
    return {
      ...(order.file || {}),
      _hasFile: Boolean(order.file && order.file.name),
      _receipt: order.receipt || null,
      _paymentStatus: order.paymentStatus || (order.receipt ? "Receipt Attached" : "Unpaid")
    };
  }

  function mapDbOrderToItem(row) {
    if (!row) return null;
    const createdIso = row.created_at || new Date().toISOString();
    let ts = "";
    try {
      ts = new Date(createdIso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    } catch (e) {
      ts = getCurrentTimestamp();
    }
    const fm = row.file_meta || null;
    const file = fm && fm._hasFile
      ? { id: fm.id || null, name: fm.name, size: fm.size, type: fm.type, url: fm.url }
      : (fm && fm.name && !fm._receipt ? fm : null);
    const receipt = (fm && fm._receipt) || null;
    const paymentStatus = (fm && fm._paymentStatus) || (receipt ? "Receipt Attached" : "Unpaid");
    return {
      id: row.id,
      shopKey: row.shop_key || "alkim",
      ticket: row.ticket || "#001",
      timestamp: ts,
      createdAtIso: createdIso,
      orderDate: row.order_date || getTodayDateStr(),
      name: row.name || "Customer",
      contactNumber: row.contact_number || "",
      source: row.source || "QR Scan",
      serviceTag: row.service_tag || "Doc Print (Short/A4)",
      qty: Math.max(1, Number(row.qty || 1)),
      isRush: Boolean(row.is_rush),
      deliveryMethod: row.delivery_method || "upload",
      deliveryDetail: row.delivery_detail || "",
      notes: row.notes || "",
      file,
      receipt,
      paymentStatus,
      amount: Number(row.amount || 0),
      status: row.status || "Waiting",
      acknowledged: Boolean(row.acknowledged),
      archived: Boolean(row.archived)
    };
  }

  function mapItemToDbOrder(item) {
    return {
      shop_key: item.shopKey || "alkim",
      ticket: item.ticket || "#001",
      name: item.name || "Customer",
      contact_number: item.contactNumber || "",
      source: item.source || "QR Scan",
      service: item.serviceTag || "Doc Print (Short/A4)",
      service_tag: item.serviceTag || "Doc Print (Short/A4)",
      qty: Math.max(1, Number(item.qty || 1)),
      is_rush: Boolean(item.isRush),
      delivery_method: item.deliveryMethod || "upload",
      delivery_detail: item.deliveryDetail || "",
      notes: item.notes || "",
      file_meta: packFileMeta(item),
      amount: Number(item.amount || 0),
      status: item.status || "Waiting",
      acknowledged: Boolean(item.acknowledged),
      archived: Boolean(item.archived),
      order_date: item.orderDate || getTodayDateStr()
    };
  }

  function recomputeNextTicketsFromItems(state) {
    if (!state.shopNextTicket || typeof state.shopNextTicket !== "object") {
      state.shopNextTicket = {};
    }
    const today = getTodayDateStr();
    ["alkim", "gcl"].forEach((k) => {
      const maxNum = (state.items || [])
        .filter((i) => (i.shopKey || "alkim") === k && (!i.orderDate || i.orderDate === today))
        .reduce((max, i) => {
          const n = parseInt(String(i.ticket || "").replace(/[^0-9]/g, ""), 10);
          return Number.isFinite(n) && n > max ? n : max;
        }, 0);
      state.shopNextTicket[k] = maxNum + 1;
    });
  }

  function supabaseRestHeaders(extra) {
    return Object.assign({
      apikey: SUPABASE_ANON_KEY,
      Authorization: "Bearer " + SUPABASE_ANON_KEY,
      "Content-Type": "application/json",
      Prefer: "return=representation"
    }, extra || {});
  }

  async function fetchCloudState(detectNew = false) {
    if (!cloudEnabled) return;
    if (detectNew && (cloudMutationInFlight > 0 || Date.now() < cloudPollPauseUntil)) return;
    const today = getTodayDateStr();
    try {
      const ordRes = await fetch(`${SUPABASE_URL}/rest/v1/tepa_orders?order=id.asc`, {
        method: "GET",
        headers: supabaseRestHeaders(),
        cache: "no-store"
      });

      let newlyArrived = [];
      let changed = false;

      if (ordRes.ok) {
        const orderRows = await ordRes.json();
        if (Array.isArray(orderRows)) {
          const allMapped = orderRows.map(mapDbOrderToItem).filter(Boolean);
          const liveList = allMapped.filter((i) => !i.archived);
          const prevSerialized = JSON.stringify(cachedState.items || []);

          if (detectNew) {
            newlyArrived = liveList.filter((item) => !knownOrderIds.has(item.id));
          }
          allMapped.forEach((item) => knownOrderIds.add(item.id));

          cachedState.items = liveList;
          recomputeNextTicketsFromItems(cachedState);
          cachedState.auditLog = allMapped
            .filter((i) => i.status === "Completed" || i.status === "Done")
            .map((i) => ({
              auditId: "AUD-" + i.id,
              shopKey: i.shopKey || "alkim",
              date: i.orderDate || today,
              time: i.timestamp,
              ticket: i.ticket,
              customer: i.name,
              source: i.source,
              deliveryMethod: i.deliveryMethod,
              deliveryDetail: i.deliveryDetail,
              service: i.serviceTag,
              amount: Number(i.amount || 0),
              status: "PAID & COMPLETED"
            }));

          if (JSON.stringify(cachedState.items) !== prevSerialized) {
            changed = true;
          }
        }
      }

      const stRes = await fetch(`${SUPABASE_URL}/rest/v1/tepa_shop_status?select=*`, {
        method: "GET",
        headers: supabaseRestHeaders(),
        cache: "no-store"
      });
      if (stRes.ok) {
        const statusRows = await stRes.json();
        if (Array.isArray(statusRows)) {
          if (!cachedState.shopStatuses) cachedState.shopStatuses = defaultShopStatuses();
          const prevStatusStr = JSON.stringify(cachedState.shopStatuses);
          statusRows.forEach((r) => {
            if (r && r.shop_key) {
              cachedState.shopStatuses[r.shop_key] = {
                status: r.status || "open",
                customMessage: r.custom_message || ""
              };
            }
          });
          if (JSON.stringify(cachedState.shopStatuses) !== prevStatusStr) {
            changed = true;
          }
        }
      }

      saveLocalState(cachedState);

      if (detectNew) {
        if (newlyArrived.length > 0) {
          newlyArrived.forEach((order) => notifyListeners("NEW_ORDER", order));
        } else if (changed) {
          notifyListeners("SYNC", null);
        }
      }
    } catch (err) {
      console.warn("Supabase REST fetch error:", err);
    }
  }

  function subscribeSupabaseRealtime() {
    if (!cloudEnabled || !supabaseClient) return;
    if (realtimeChannel) {
      try { supabaseClient.removeChannel(realtimeChannel); } catch (e) {}
    }
    realtimeChannel = supabaseClient
      .channel("tepa-realtime")
      .on("postgres_changes", { event: "*", schema: "public", table: "tepa_orders" }, (payload) => {
        if (!cachedState) cachedState = loadLocalState();
        if (payload.eventType === "INSERT" && payload.new) {
          const mapped = mapDbOrderToItem(payload.new);
          const isNew = !knownOrderIds.has(mapped.id);
          knownOrderIds.add(mapped.id);
          const idx = cachedState.items.findIndex((i) => i.id === mapped.id);
          if (idx >= 0) cachedState.items[idx] = mapped;
          else cachedState.items.push(mapped);
          recomputeNextTicketsFromItems(cachedState);
          saveLocalState(cachedState);
          if (isNew) {
            notifyListeners("NEW_ORDER", mapped);
          } else {
            notifyListeners("SYNC", null);
          }
        } else if (payload.eventType === "UPDATE" && payload.new) {
          const mapped = mapDbOrderToItem(payload.new);
          knownOrderIds.add(mapped.id);
          const idx = cachedState.items.findIndex((i) => i.id === mapped.id);
          if (idx >= 0) cachedState.items[idx] = mapped;
          else cachedState.items.push(mapped);
          saveLocalState(cachedState);
          notifyListeners("SYNC", null);
        } else if (payload.eventType === "DELETE" && payload.old) {
          cachedState.items = cachedState.items.filter((i) => i.id !== payload.old.id);
          recomputeNextTicketsFromItems(cachedState);
          saveLocalState(cachedState);
          notifyListeners("SYNC", null);
        }
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "tepa_shop_status" }, (payload) => {
        if (!cachedState) cachedState = loadLocalState();
        if (!cachedState.shopStatuses) cachedState.shopStatuses = defaultShopStatuses();
        if (payload.new && payload.new.shop_key) {
          cachedState.shopStatuses[payload.new.shop_key] = {
            status: payload.new.status || "open",
            customMessage: payload.new.custom_message || ""
          };
          saveLocalState(cachedState);
          notifyListeners("SHOP_STATUS", cachedState.shopStatuses);
        }
      })
      .subscribe();
  }

  async function initSupabase() {
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY) return false;
    cloudEnabled = true;
    await fetchCloudState(false);
    if (cloudPollTimer) clearInterval(cloudPollTimer);
    cloudPollTimer = setInterval(() => fetchCloudState(true), 3000);

    try {
      if (global.supabase && typeof global.supabase.createClient === "function") {
        supabaseClient = global.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
        subscribeSupabaseRealtime();
      }
    } catch (err) {
      console.warn("Supabase Realtime optional init skipped:", err);
    }
    return true;
  }

  function getShopStatus(shopKey) {
    const key = shopKey === "gcl" ? "gcl" : "alkim";
    const st = getState();
    const map = (st && st.shopStatuses) || defaultShopStatuses();
    return map[key] || { status: "open", customMessage: "" };
  }

  async function setShopStatus(shopKey, status, customMessage = "") {
    const key = shopKey === "gcl" ? "gcl" : "alkim";
    const st = getState();
    if (!st.shopStatuses) st.shopStatuses = defaultShopStatuses();
    st.shopStatuses[key] = {
      status: status || "open",
      customMessage: String(customMessage || "").trim()
    };
    saveLocalState(st);

    if (cloudEnabled) {
      try {
        await fetch(`${SUPABASE_URL}/rest/v1/tepa_shop_status?on_conflict=shop_key`, {
          method: "POST",
          headers: supabaseRestHeaders({ Prefer: "resolution=merge-duplicates,return=representation" }),
          body: JSON.stringify({
            shop_key: key,
            status: st.shopStatuses[key].status,
            custom_message: st.shopStatuses[key].customMessage,
            updated_at: new Date().toISOString()
          })
        });
      } catch (err) {
        console.warn("Supabase setShopStatus error:", err);
      }
    }

    if (channel) {
      try {
        channel.postMessage({ type: "SHOP_STATUS", state: st, payload: st.shopStatuses });
      } catch (e) {}
    }
    notifyListeners("SHOP_STATUS", st.shopStatuses);
    return st.shopStatuses[key];
  }

  async function submitInquiry({ inquiryType, name, emailOrContact, subjectOrShop, message }) {
    const record = {
      inquiry_type: inquiryType || "contact",
      name: String(name || "").trim(),
      email_or_contact: String(emailOrContact || "").trim(),
      subject_or_shop: String(subjectOrShop || "").trim(),
      message: String(message || "").trim(),
      created_at: new Date().toISOString()
    };

    if (cloudEnabled && supabaseClient) {
      try {
        const { error } = await supabaseClient.from("tepa_inquiries").insert(record);
        if (!error) return { ok: true, cloud: true };
      } catch (err) {
        console.warn("Supabase submitInquiry fallback:", err);
      }
    }

    try {
      const list = JSON.parse(localStorage.getItem("tepa_contact_messages") || "[]");
      list.unshift({ id: Date.now(), ...record });
      localStorage.setItem("tepa_contact_messages", JSON.stringify(list));
    } catch (e) {}
    return { ok: true, cloud: false };
  }

  async function fetchAuditHistory(shopKey, startDate, endDate) {
    const key = shopKey === "gcl" ? "gcl" : "alkim";
    const start = startDate || getTodayDateStr();
    const end = endDate || start;

    if (cloudEnabled) {
      try {
        const res = await fetch(
          `${SUPABASE_URL}/rest/v1/tepa_orders?shop_key=eq.${encodeURIComponent(key)}&status=in.(Completed,Done)&order_date=gte.${encodeURIComponent(start)}&order_date=lte.${encodeURIComponent(end)}&order=id.asc`,
          { method: "GET", headers: supabaseRestHeaders(), cache: "no-store" }
        );
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data)) {
            return data.map((row) => {
              const mapped = mapDbOrderToItem(row);
              return {
                auditId: "AUD-" + mapped.id,
                shopKey: mapped.shopKey,
                date: mapped.orderDate,
                time: mapped.timestamp,
                ticket: mapped.ticket,
                customer: mapped.name,
                source: mapped.source,
                deliveryMethod: mapped.deliveryMethod,
                deliveryDetail: mapped.deliveryDetail,
                service: mapped.serviceTag,
                amount: Number(mapped.amount || 0),
                status: "PAID & COMPLETED"
              };
            });
          }
        }
      } catch (err) {
        console.warn("Supabase REST fetchAuditHistory fallback:", err);
      }
    }

    const st = getState();
    return (st.auditLog || []).filter((entry) => {
      if ((entry.shopKey || "alkim") !== key) return false;
      const d = entry.date || getTodayDateStr();
      return d >= start && d <= end;
    });
  }

  function purgeLegacyDemoOrders(state) {
    if (!state) return;
    const demoNames = new Set(["clarissa gomez", "juan dela cruz", "ana reyes", "mae", "maria santos"]);
    if (Array.isArray(state.items)) {
      state.items = state.items.filter((i) => !demoNames.has(String(i && i.name || "").trim().toLowerCase()));
    }
    if (Array.isArray(state.auditLog)) {
      state.auditLog = state.auditLog.filter((e) => !demoNames.has(String(e && e.customer || "").trim().toLowerCase()));
    }
    saveLocalState(state);
  }

  async function init() {
    cachedState = loadLocalState();
    purgeLegacyDemoOrders(cachedState);
    lastKnownVersion = cachedState.version || 1;

    await initSupabase();
    if (!cloudEnabled) {
      await detectServer();
      if (serverMode) {
        await fetchServerState();
        if (pollTimer) clearInterval(pollTimer);
        pollTimer = setInterval(fetchServerState, 1400);
      }
    }

    if (channel) {
      channel.onmessage = function (ev) {
        if (!ev.data || !ev.data.state) return;
        cachedState = ev.data.state;
        lastKnownVersion = cachedState.version || Date.now();
        saveLocalState(cachedState);
        notifyListeners(ev.data.type || "SYNC", ev.data.payload || null);
      };
    }

    global.addEventListener("storage", function (ev) {
      if (ev.key !== STORAGE_KEY || !ev.newValue) return;
      try {
        const next = JSON.parse(ev.newValue);
        const prevIds = new Set((cachedState && cachedState.items ? cachedState.items : []).map((i) => i.id));
        const incoming = (next.items || []).filter((i) => !prevIds.has(i.id) && i.status !== "Completed");
        cachedState = next;
        lastKnownVersion = next.version || Date.now();
        if (incoming.length > 0) {
          incoming.forEach((order) => notifyListeners("NEW_ORDER", order));
        } else {
          notifyListeners("SYNC", null);
        }
      } catch (e) {}
    });

    notifyListeners("INIT", null);
    return cachedState;
  }

  function getState() {
    if (!cachedState) cachedState = loadLocalState();
    return cachedState;
  }

  async function saveState(nextState, eventType, payload) {
    const prevSnapshot = loadLocalState();
    const prevItems = Array.isArray(prevSnapshot && prevSnapshot.items) ? prevSnapshot.items : [];
    nextState.version = (nextState.version || 0) + 1;
    cachedState = nextState;
    lastKnownVersion = nextState.version;
    saveLocalState(nextState);

    if (cloudEnabled && eventType !== "NEW_ORDER") {
      cloudMutationInFlight++;
      try {
        const nextIds = new Set((nextState.items || []).map((i) => i.id));
        const deletedItems = prevItems.filter((i) => !nextIds.has(i.id));
        for (const del of deletedItems) {
          const shopKey = del.shopKey || "alkim";
          const filter = del.ticket
            ? `ticket=eq.${encodeURIComponent(del.ticket)}&shop_key=eq.${encodeURIComponent(shopKey)}`
            : `id=eq.${encodeURIComponent(del.id)}`;
          await fetch(`${SUPABASE_URL}/rest/v1/tepa_orders?${filter}`, {
            method: "DELETE",
            headers: supabaseRestHeaders()
          });
        }
        const prevMap = new Map(prevItems.map((i) => [i.id, i]));
        const changedItems = (nextState.items || []).filter((item) => {
          const old = prevMap.get(item.id);
          if (!old) return true;
          return (
            old.status !== item.status ||
            Number(old.amount) !== Number(item.amount) ||
            old.serviceTag !== item.serviceTag ||
            old.acknowledged !== item.acknowledged ||
            old.notes !== item.notes ||
            old.paymentStatus !== item.paymentStatus
          );
        });
        for (const item of changedItems) {
          const shopKey = item.shopKey || "alkim";
          const filter = item.ticket
            ? `ticket=eq.${encodeURIComponent(item.ticket)}&shop_key=eq.${encodeURIComponent(shopKey)}`
            : `id=eq.${encodeURIComponent(item.id)}`;
          const res = await fetch(`${SUPABASE_URL}/rest/v1/tepa_orders?${filter}`, {
            method: "PATCH",
            headers: supabaseRestHeaders(),
            body: JSON.stringify({
              status: item.status,
              amount: Number(item.amount || 0),
              service: item.serviceTag,
              service_tag: item.serviceTag,
              acknowledged: Boolean(item.acknowledged),
              notes: item.notes || "",
              file_meta: packFileMeta(item)
            })
          });
          if (!res.ok) {
            console.error("Supabase REST PATCH error:", res.status, await res.text());
          }
        }
      } catch (err) {
        console.error("Supabase REST state sync error:", err);
      } finally {
        cloudMutationInFlight = Math.max(0, cloudMutationInFlight - 1);
        cloudPollPauseUntil = Date.now() + 2000;
      }
    }

    if (serverMode) {
      try {
        await fetch("/api/state", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(nextState)
        });
      } catch (err) {
        console.warn("Server state sync error:", err);
      }
    }

    if (channel) {
      try {
        channel.postMessage({ type: eventType || "SYNC", state: nextState, payload: payload || null });
      } catch (e) {}
    }

    notifyListeners(eventType || "SYNC", payload || null);
    return nextState;
  }

  /**
   * Create and broadcast a new incoming print order (from QR Portal, Storefront, or Walk-In).
   */
  async function submitOrder(orderInput) {
    const state = getState();
    const shopKey = orderInput.shopKey || "alkim";
    if (!state.shopNextTicket || typeof state.shopNextTicket !== "object") {
      state.shopNextTicket = {};
    }
    const shopTicketNum = Number(state.shopNextTicket[shopKey]) || Number(state.nextTicket) || 1;
    const orderPayload = {
      id: Date.now() + Math.floor(Math.random() * 1000),
      shopKey,
      ticket: formatTicketNum(shopTicketNum),
      timestamp: getCurrentTimestamp(),
      createdAtIso: new Date().toISOString(),
      orderDate: getTodayDateStr(),
      name: String(orderInput.name || "Customer").trim(),
      contactNumber: String(orderInput.contactNumber || "").trim(),
      source: orderInput.source || "QR Scan",
      serviceTag: orderInput.serviceTag || "Doc Print (Short/A4)",
      qty: Math.max(1, Number(orderInput.qty || 1)),
      isRush: Boolean(orderInput.isRush),
      deliveryMethod: orderInput.deliveryMethod || "upload",
      deliveryDetail: String(orderInput.deliveryDetail || "").trim(),
      notes: String(orderInput.notes || "").trim(),
      file: orderInput.file || null,
      receipt: orderInput.receipt || null,
      paymentStatus: orderInput.paymentStatus || (orderInput.receipt ? "Receipt Attached" : "Unpaid"),
      amount: Number(orderInput.amount || 0),
      status: "Waiting",
      acknowledged: orderInput.source === "Walk-In"
    };

    if (cloudEnabled) {
      try {
        const today = getTodayDateStr();
        let maxNum = 0;
        const tRes = await fetch(
          `${SUPABASE_URL}/rest/v1/tepa_orders?shop_key=eq.${encodeURIComponent(shopKey)}&archived=eq.false&select=ticket`,
          { method: "GET", headers: supabaseRestHeaders(), cache: "no-store" }
        );
        if (tRes.ok) {
          const rows = await tRes.json();
          if (Array.isArray(rows)) {
            rows.forEach((r) => {
              const n = parseInt(String(r.ticket || "").replace(/[^0-9]/g, ""), 10);
              if (Number.isFinite(n) && n > maxNum) maxNum = n;
            });
          }
        }
        orderPayload.ticket = formatTicketNum(maxNum + 1);

        let inserted = null;
        const postRes = await fetch(`${SUPABASE_URL}/rest/v1/tepa_orders`, {
          method: "POST",
          headers: supabaseRestHeaders(),
          body: JSON.stringify(mapItemToDbOrder(orderPayload))
        });

        if (postRes.ok) {
          const arr = await postRes.json();
          inserted = Array.isArray(arr) ? arr[0] : arr;
        } else {
          const errText = await postRes.text();
          console.error("Supabase REST tepa_orders POST error:", postRes.status, errText);
          const minimalRow = {
            ticket: orderPayload.ticket,
            shop_key: orderPayload.shopKey || "alkim",
            name: orderPayload.name || "Customer",
            service: orderPayload.serviceTag || "Doc Print (Short/A4)",
            qty: Math.max(1, Number(orderPayload.qty || 1)),
            amount: Number(orderPayload.amount || 0),
            status: "Waiting",
            order_date: orderPayload.orderDate || today
          };
          const retryRes = await fetch(`${SUPABASE_URL}/rest/v1/tepa_orders`, {
            method: "POST",
            headers: supabaseRestHeaders(),
            body: JSON.stringify(minimalRow)
          });
          if (retryRes.ok) {
            const arr = await retryRes.json();
            inserted = Array.isArray(arr) ? arr[0] : arr;
          } else {
            const retryErr = await retryRes.text();
            console.error("Supabase REST minimal retry error:", retryRes.status, retryErr);
          }
        }

        if (inserted) {
          const created = mapDbOrderToItem(inserted);
          knownOrderIds.add(created.id);
          const idx = state.items.findIndex((i) => i.id === created.id);
          if (idx >= 0) state.items[idx] = created;
          else state.items.push(created);
          state.shopNextTicket[shopKey] = maxNum + 2;
          saveLocalState(state);
          if (channel) {
            try { channel.postMessage({ type: "NEW_ORDER", state, payload: created }); } catch (e) {}
          }
          notifyListeners("NEW_ORDER", created);
          return created;
        }
      } catch (err) {
        console.error("Supabase REST submitOrder exception:", err);
      }
    }

    if (serverMode) {
      try {
        const res = await fetch("/api/orders", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(orderPayload)
        });
        if (res.ok) {
          const result = await res.json();
          if (result.state) {
            cachedState = result.state;
            if (!cachedState.shopNextTicket || typeof cachedState.shopNextTicket !== "object") {
              cachedState.shopNextTicket = {};
            }
            cachedState.shopNextTicket[shopKey] = shopTicketNum + 1;
            lastKnownVersion = cachedState.version || Date.now();
            saveLocalState(cachedState);
          }
          const created = result.order || orderPayload;
          if (channel) {
            channel.postMessage({ type: "NEW_ORDER", state: cachedState, payload: created });
          }
          notifyListeners("NEW_ORDER", created);
          return created;
        }
      } catch (err) {
        console.warn("Server order endpoint fallback:", err);
      }
    }

    state.shopNextTicket[shopKey] = shopTicketNum + 1;
    state.nextTicket = Math.max((state.nextTicket || 1) + 1, shopTicketNum + 1);
    state.items.push(orderPayload);
    await saveState(state, "NEW_ORDER", orderPayload);
    return orderPayload;
  }

  async function updatePaymentStatus(orderId, newStatus) {
    const state = getState();
    const item = (state.items || []).find((i) => i.id === orderId);
    if (!item) return null;
    item.paymentStatus = newStatus;
    state.version = (state.version || 0) + 1;
    cachedState = state;
    lastKnownVersion = state.version;
    saveLocalState(state);

    if (cloudEnabled && supabaseClient) {
      try {
        await supabaseClient
          .from("tepa_orders")
          .update({ file_meta: packFileMeta(item) })
          .eq("id", orderId);
      } catch (err) {
        console.warn("Supabase updatePaymentStatus error:", err);
      }
    }

    if (channel) {
      try {
        channel.postMessage({ type: "UPDATE_ITEM", state, payload: item });
      } catch (e) {}
    }
    notifyListeners("UPDATE_ITEM", item);
    return item;
  }

  async function resetShopDayQueue(shopKey) {
    const key = shopKey === "gcl" ? "gcl" : "alkim";
    const state = getState();
    if (cloudEnabled) {
      cloudMutationInFlight++;
      try {
        // Soft-archive Completed/Done orders so Excel Audit history is preserved
        await fetch(`${SUPABASE_URL}/rest/v1/tepa_orders?shop_key=eq.${encodeURIComponent(key)}&status=in.(Completed,Done)`, {
          method: "PATCH",
          headers: supabaseRestHeaders(),
          body: JSON.stringify({ archived: true })
        });
        // Delete only uncompleted rows
        await fetch(`${SUPABASE_URL}/rest/v1/tepa_orders?shop_key=eq.${encodeURIComponent(key)}&status=not.in.(Completed,Done)`, {
          method: "DELETE",
          headers: supabaseRestHeaders()
        });
      } catch (err) {
        console.warn("Supabase resetShopDayQueue error:", err);
      } finally {
        cloudMutationInFlight = Math.max(0, cloudMutationInFlight - 1);
        cloudPollPauseUntil = Date.now() + 2000;
      }
    }
    state.items = (state.items || []).filter((item) => (item.shopKey || "alkim") !== key);
    if (!state.shopNextTicket || typeof state.shopNextTicket !== "object") {
      state.shopNextTicket = {};
    }
    state.shopNextTicket[key] = 1;
    if (state.items.length === 0) {
      state.nextTicket = 1;
    }
    state.version = (state.version || 0) + 1;
    cachedState = state;
    lastKnownVersion = state.version;
    saveLocalState(state);
    if (channel) {
      try { channel.postMessage({ type: "SYNC", state, payload: null }); } catch (e) {}
    }
    notifyListeners("SYNC", null);
    return state;
  }

  function subscribe(fn) {
    if (typeof fn === "function") listeners.push(fn);
    return () => {
      listeners = listeners.filter((x) => x !== fn);
    };
  }

  // =========================================================================
  // SHOP OWNER AUTH HELPERS (STRICT SUPABASE RPC + DEVICE-PERSISTED LOGIN)
  // =========================================================================
  const DEVICE_AUTH_KEY = "tepa_shop_auth_v2";

  function getStoredShopKey() {
    try {
      localStorage.removeItem("tepa_authenticated_shop");
      sessionStorage.removeItem("tepa_authenticated_shop");
      const r = localStorage.getItem(DEVICE_AUTH_KEY);
      if (r === "alkim" || r === "gcl") {
        sessionStorage.setItem(DEVICE_AUTH_KEY, r);
        return r;
      }
      const s = sessionStorage.getItem(DEVICE_AUTH_KEY);
      if (s === "alkim" || s === "gcl") return s;
    } catch (e) {}
    return null;
  }

  function isShopAuthenticated() {
    const key = getStoredShopKey();
    return key === "alkim" || key === "gcl";
  }

  function getActiveShop() {
    const key = getStoredShopKey();
    return (key && SHOPS[key]) ? SHOPS[key] : null;
  }

  function switchActiveShop(shopKey) {
    if (shopKey !== "alkim" && shopKey !== "gcl") return null;
    try {
      sessionStorage.setItem(DEVICE_AUTH_KEY, shopKey);
      localStorage.setItem(DEVICE_AUTH_KEY, shopKey);
    } catch (e) {}
    notifyListeners("SYNC", null);
    return SHOPS[shopKey];
  }

  async function loginShopOwner(username, password, remember) {
    const u = String(username || "").trim();
    const p = String(password || "").trim();
    if (!u || !p) return false;

    try {
      const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/verify_shop_login`, {
        method: "POST",
        headers: supabaseRestHeaders(),
        body: JSON.stringify({ p_username: u, p_password: p })
      });
      if (!res.ok) {
        console.error("Supabase verify_shop_login error:", res.status, await res.text());
        return false;
      }
      const rows = await res.json();
      const match = Array.isArray(rows) ? rows[0] : rows;
      if (match && (match.shop_key === "alkim" || match.shop_key === "gcl")) {
        try {
          sessionStorage.setItem(DEVICE_AUTH_KEY, match.shop_key);
          localStorage.setItem(DEVICE_AUTH_KEY, match.shop_key);
        } catch (e) {}
        return true;
      }
    } catch (err) {
      console.error("verify_shop_login network error:", err);
    }
    return false;
  }

  function logoutShopOwner() {
    try {
      sessionStorage.removeItem(DEVICE_AUTH_KEY);
      sessionStorage.removeItem(AUTH_SESSION_KEY);
      localStorage.removeItem(DEVICE_AUTH_KEY);
      localStorage.removeItem(AUTH_REMEMBER_KEY);
    } catch (e) {}
  }

  // =========================================================================
  // AUDIO CHIME SYNTHESIZER (WEB AUDIO API)
  // =========================================================================
  function playOrderChime(type) {
    try {
      const AudioCtx = global.AudioContext || global.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;

      const isIncoming = type === "incoming" || type === "new";
      const notes = isIncoming ? [659.25, 880, 1174.66] : [587.33, 880];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = isIncoming ? "triangle" : "sine";
        osc.frequency.setValueAtTime(freq, now + idx * 0.12);
        gain.gain.setValueAtTime(0.001, now + idx * 0.12);
        gain.gain.exponentialRampToValueAtTime(0.28, now + idx * 0.12 + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.12 + 0.45);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.12);
        osc.stop(now + idx * 0.12 + 0.5);
      });
    } catch (e) {}
  }

  // =========================================================================
  // DELIVERY METHOD DISPLAY HELPERS
  // =========================================================================
  function getDeliveryBadgeInfo(method) {
    switch (method) {
      case "upload":
        return {
          label: "Uploaded File",
          short: "File Synced",
          icon: "",
          badgeClass: "bg-cyan-500/15 text-cyan-300 border-cyan-500/30"
        };
      case "gmail":
        return {
          label: "Sent via Gmail",
          short: "Gmail",
          icon: "",
          badgeClass: "bg-rose-500/15 text-rose-300 border-rose-500/30"
        };
      case "messenger":
        return {
          label: "Sent via Messenger",
          short: "Messenger",
          icon: "",
          badgeClass: "bg-indigo-500/15 text-indigo-300 border-indigo-500/30"
        };
      default:
        return {
          label: "Walk-In Counter",
          short: "Counter",
          icon: "",
          badgeClass: "bg-slate-800 text-slate-300 border-slate-700"
        };
    }
  }

  function getQrPortalUrl(shopKey) {
    let url = "";
    if (serverMode && serverLanUrl) {
      url = serverLanUrl.replace(/\/$/, "") + "/qr.html";
    } else {
      const base = global.location.href.split("#")[0].split("?")[0];
      const dir = base.substring(0, base.lastIndexOf("/") + 1);
      url = dir + "qr.html";
    }
    if (shopKey) {
      url += "?shop=" + encodeURIComponent(shopKey);
    }
    return url;
  }

  global.TePaSync = {
    SHOPS,
    SHOP_INFO,
    SERVICES,
    RUSH_FEE,
    init,
    getState,
    saveState,
    submitOrder,
    updatePaymentStatus,
    resetShopDayQueue,
    uploadFile,
    getFileObjectUrl,
    subscribe,
    isCloudMode: () => Boolean(cloudEnabled),
    isServerMode: () => serverMode,
    getServerLanUrl: () => serverLanUrl,
    getQrPortalUrl,
    getShopStatus,
    setShopStatus,
    submitInquiry,
    fetchAuditHistory,
    isShopAuthenticated,
    getActiveShop,
    switchActiveShop,
    loginShopOwner,
    logoutShopOwner,
    playOrderChime,
    getDeliveryBadgeInfo,
    formatTicketNum,
    getCurrentTimestamp,
    formatFileSize,
    escapeHtml
  };
})(window);
