import { API_URL } from './config.js';

let _etiketler = [];
let _tags = [];
let _labels = [];
let _yapimcilar = [];

function getResponsePreview(text) {
    return String(text || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 120);
}

function looksLikeJson(text) {
    const trimmed = String(text || '').trim();
    return trimmed.startsWith('{') || trimmed.startsWith('[');
}

function parseApiResponse(text, contentType) {
    const isJsonContent = contentType.toLowerCase().includes('application/json');

    if (!isJsonContent && !looksLikeJson(text)) {
        const typeLabel = contentType || 'bilinmeyen içerik';
        const preview = getResponsePreview(text);
        throw new Error(`API JSON bekliyordu ama ${typeLabel} döndü.${preview ? ` İlk bölüm: ${preview}` : ''}`);
    }

    try {
        return JSON.parse(text);
    } catch {
        throw new Error('API cevabı JSON olarak okunamadı.');
    }
}

export async function loadApiData() {
    const response = await fetch(API_URL, {
        headers: { accept: 'application/json' },
        cache: 'no-store'
    });
    const contentType = response.headers.get('content-type') || '';
    const responseText = await response.text();

    if (!response.ok) {
        const detail = getResponsePreview(responseText);
        throw new Error(`API isteği başarısız: ${response.status} ${response.statusText}${detail ? ` - ${detail}` : ''}`);
    }

    const data = parseApiResponse(responseText, contentType);

    // Sayfalara göre verileri al
    _etiketler = Array.isArray(data.etiketler) ? data.etiketler : [];
    _tags = Array.isArray(data.tags) ? data.tags : [];
    _labels = Array.isArray(data.labels) ? data.labels : [];
    _yapimcilar = (Array.isArray(data.yapimcilar) ? data.yapimcilar : [])
        .map(item => item['believe-name']?.trim())
        .filter(Boolean);
}

// --- Getter fonksiyonları ---
export function getEtiketlerData() {
    return _etiketler;
}

export function getTagsGenreList() {
    return _tags.map(item => item.genre?.trim()).filter(Boolean);
}

export function getLabelsData() {
    return _labels;
}

export function getYapimcilarList() {
    return _yapimcilar;
}



