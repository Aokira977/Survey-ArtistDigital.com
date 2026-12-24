/* =========================================================
   Digital Artist Research Survey — Aokira Research Project
   Developer: Aokira / Firman
   Opsi B: Pure Vanilla JS (fetch API) tanpa SDK / bundler
   ========================================================= */

(() => {
  "use strict";

  const SUPABASE_CONFIG = {
    url: "https://dsmoysaunyacemlfmfvr.supabase.co",
    anonKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRzbW95c2F1bnlhY2VtbGZtZnZyIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTgwMzU3MjgsImV4cCI6MjExMzYxMTcyOH0.1ChTT9hDiemC4lvjD6lAwkVf9xZDBE_M-NySAboLoQA",
    tableName: "survey_responses",
    artworkBucket: "artworks",
    maxFileSizeBytes: 5 * 1024 * 1024, // 5 MB
    allowedExtensions: ["jpg", "jpeg", "png", "webp"],

    // Ubah ke true HANYA setelah Edge Function "send-certificate" aktif
    enableCertificateEdgeFunction: false,
    certificateFunctionName: "send-certificate",
  };

  function isConfigured() {
    return (
      SUPABASE_CONFIG.url.startsWith("https://") &&
      SUPABASE_CONFIG.anonKey.length > 20
    );
  }

  function buildAuthHeaders(extra = {}) {
    const key = SUPABASE_CONFIG.anonKey.trim();
    return {
      apikey: key,
      Authorization: `Bearer ${key}`,
      ...extra,
    };
  }

  function generateCertificateNumber() {
    const now = new Date();
    const y = now.getUTCFullYear();
    const m = String(now.getUTCMonth() + 1).padStart(2, "0");
    const d = String(now.getUTCDate()).padStart(2, "0");
    const randomPart = Math.random().toString(36).slice(2, 8).toUpperCase();
    return `ARP-${y}${m}${d}-${randomPart}`;
  }

  function buildArtworkPath(file) {
    const extRaw = file.name.split(".").pop()?.toLowerCase() || "png";
    const ext = SUPABASE_CONFIG.allowedExtensions.includes(extRaw) ? extRaw : "png";
    const now = new Date();
    const datePrefix = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/${String(now.getUTCDate()).padStart(2, "0")}`;
    const uniqueId =
      typeof crypto?.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    return `${datePrefix}/${uniqueId}.${ext}`;
  }

  async function readErrorMessage(response, fallback) {
    try {
      const text = await response.text();
      if (!text) return `${fallback} (HTTP ${response.status})`;
      try {
        const json = JSON.parse(text);
        return json.message || json.error || json.hint || `${fallback} (HTTP ${response.status})`;
      } catch {
        return `${fallback} (HTTP ${response.status}): ${text.slice(0, 140)}`;
      }
    } catch {
      return `${fallback} (HTTP ${response.status})`;
    }
  }

  async function uploadArtwork(file) {
    if (!file) throw new Error("File karya tidak ditemukan.");

    const ext = file.name.split(".").pop()?.toLowerCase() || "";
    if (!SUPABASE_CONFIG.allowedExtensions.includes(ext)) {
      throw new Error("Format karya harus JPG, JPEG, PNG, atau WEBP.");
    }
    if (file.size > SUPABASE_CONFIG.maxFileSizeBytes) {
      throw new Error("Ukuran karya melebihi batas maksimal 5 MB.");
    }

    const filePath = buildArtworkPath(file);
    const contentType = file.type || `image/${ext === "jpg" ? "jpeg" : ext}`;

    // Ubah ke Blob dari ArrayBuffer agar aman di Chrome Android
    const buffer = await file.arrayBuffer();
    const bodyBlob = new Blob([buffer], { type: contentType });

    const endpoint = `${SUPABASE_CONFIG.url}/storage/v1/object/${SUPABASE_CONFIG.artworkBucket}/${filePath}`;
    let response;
    try {
      response = await fetch(endpoint, {
        method: "POST",
        headers: buildAuthHeaders({
          "Content-Type": contentType,
          "x-upsert": "false",
        }),
        body: bodyBlob,
      });
    } catch (err) {
      throw new Error(`Koneksi upload gagal (${err?.message || "Failed to fetch"}).`);
    }

    if (!response.ok) {
      throw new Error(await readErrorMessage(response, "Upload karya gagal"));
    }

    return filePath;
  }

  async function insertSurveyRow(record) {
    const endpoint = `${SUPABASE_CONFIG.url}/rest/v1/${SUPABASE_CONFIG.tableName}`;
    let response;
    try {
      response = await fetch(endpoint, {
        method: "POST",
        headers: buildAuthHeaders({
          "Content-Type": "application/json",
          Prefer: "return=minimal",
        }),
        body: JSON.stringify(record),
      });
    } catch (err) {
      throw new Error(`Koneksi simpan data gagal (${err?.message || "Failed to fetch"}).`);
    }

    if (!response.ok) {
      throw new Error(await readErrorMessage(response, "Penyimpanan data survei gagal"));
    }
  }

  async function triggerCertificateEmail(record) {
    if (!SUPABASE_CONFIG.enableCertificateEdgeFunction) {
      return {
        certificateEmailSent: false,
        certificateStatusMessage:
          "Data survei dan karya sudah tersimpan aman. Layanan pengiriman email sertifikat otomatis belum diaktifkan, sehingga sertifikat berstatus menunggu pemrosesan oleh penyelenggara.",
      };
    }

    try {
      const endpoint = `${SUPABASE_CONFIG.url}/functions/v1/${SUPABASE_CONFIG.certificateFunctionName}`;
      const response = await fetch(endpoint, {
        method: "POST",
        headers: buildAuthHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          participant_name: record.participant_name,
          email: record.email,
          certificate_number: record.certificate_number,
          submitted_at: record.submitted_at,
        }),
      });

      if (!response.ok) {
        return {
          certificateEmailSent: false,
          certificateStatusMessage:
            "Survei berhasil tersimpan, tetapi pengiriman email sertifikat belum terkonfirmasi.",
        };
      }

      const data = await response.json().catch(() => null);
      if (data?.sent === true) {
        return { certificateEmailSent: true, certificateStatusMessage: null };
      }
      return {
        certificateEmailSent: false,
        certificateStatusMessage:
          "Survei berhasil tersimpan, tetapi layanan email belum mengonfirmasi pengiriman sertifikat.",
      };
    } catch {
      return {
        certificateEmailSent: false,
        certificateStatusMessage:
          "Survei berhasil tersimpan, tetapi layanan email sedang tidak dapat dijangkau.",
      };
    }
  }

  async function submitSurvey(payload, artworkFile) {
    if (!isConfigured()) throw new Error("Konfigurasi Supabase belum lengkap.");

    const artworkPath = await uploadArtwork(artworkFile);
    const certificateNumber = generateCertificateNumber();

    const record = {
      participant_name: payload.participant_name,
      email: payload.email,
      artist_username: payload.artist_username || null,
      experience: payload.experience,
      drawing_application: payload.drawing_application,
      art_genre: payload.art_genre,
      answers: payload.answers,
      artwork_path: artworkPath,
      artwork_description: payload.artwork_description,
      consent_internal_analysis: payload.consent_internal_analysis,
      consent_publication: payload.consent_publication,
      follow_up_consent: payload.follow_up_consent,
      submitted_at: payload.submitted_at,
      completion_status: payload.completion_status,
      certificate_number: certificateNumber,
      certificate_email_status: "pending",
    };

    await insertSurveyRow(record);
    const certResult = await triggerCertificateEmail(record);

    return {
      certificateNumber,
      artworkPath,
      certificateEmailSent: certResult.certificateEmailSent,
      certificateStatusMessage: certResult.certificateStatusMessage,
    };
  }

  window.AokiraSupabase = {
    isConfigured,
    submitSurvey,
  };
})();
