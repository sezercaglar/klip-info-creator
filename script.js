// Google Apps Script URL'nizi buraya ekleyin
import { getEtiketlerData, getYapimcilarList, getLabelsData } from './apiManager.js';
import { setExcelGenre, getFinalGenreTags, getGenreTagsFor, hasOriginalTags, hasFallbackTags, setExcelLabel, getFinalLabelTitle, getLabelTitleFor, updateLabelInOutput, updateLabelStatusIcon } from './tagManager.js';
import { MAX_PREVIEW_ROWS } from './config.js';

let fallbackGenre = '';
let rowIndex = 2;
let fileLoaded = false;
let loadedGenre = '';
let formattedISRCGlobal = '';
let dragDownloadUrl = '';
let fileDragDepth = 0;
const downloadBtn = document.getElementById('processButton');
const fallbackGenreSelect = document.getElementById('fallbackGenreSelect');
const genreStatusIcon = document.getElementById("genreStatusIcon");
const labelStatusIcon = document.getElementById("labelStatusIcon");

const Current = { artist: '', track: '' };
const BatchDownload = {
    worksheet: null,
    rows: []
};
const PreviewSelection = {
  mouseDown: false,
  selecting: false,
  startCol: null,
  endCol: null,
  startRow: null,
  endRow: null
};

function setCurrentFromSheet(artistRaw, trackRaw) {
  Current.artist = String(artistRaw || '');
  Current.track  = String(trackRaw  || '');
}

// Artist/Track’ten statik etiket parçalarını üretir (tek yerde tanım)
function buildArtistTrackTags(artistRaw, trackRaw) {
  const formattedArtist     = formatArtist(artistRaw || '');
  const formattedTrackTitle = formatTrackTitle(trackRaw || '');
  const artistNoTr          = removeTurkishChars(formattedArtist);
  const trackNoTr           = removeTurkishChars(formattedTrackTitle);

  return [
    `${formattedArtist} - ${formattedTrackTitle}`,
    formattedArtist,
    formattedTrackTitle,
    artistNoTr,
    trackNoTr,
    `${artistNoTr} - ${trackNoTr}`
  ].join(', ');
}

// --- sink-cleanup yardımcıları (Genre: kırp + tekilleştir)
function normalizeTurkishI(s) {
  return String(s || '').normalize('NFC').replace(/i̇/g, 'i').replace(/İ/g, 'İ');
}
function tokenizeTags(str) {
  return String(str || '').split(',').map(t => normalizeTurkishI(t).trim()).filter(Boolean);
}
function stripGenrePrefixTokens(tokens) {
  return tokens.filter(t => !/^genre\s*:/i.test(t));
}
function dedupeCaseInsensitive(tokens) {
  const seen = new Set();
  const out = [];
  for (const t of tokens) {
    const key = normalizeTurkishI(t).toLowerCase();
    if (!seen.has(key)) { seen.add(key); out.push(t); }
  }
  return out;
}

function shouldFormatArtistTrack() {
    return document.getElementById('formatTitleCaseCheckbox')?.checked ?? false;
}

function titleCaseWord(word) {
    const preserveWords = new Set(['DJ', 'MC', 'DMC', 'EP', 'LP', 'R&B']);
    const lowerWords = new Set(['ve', 'ile']);
    const normalizedWord = String(word || '').trim();
    if (!normalizedWord) return '';

    const upperWord = normalizedWord.toLocaleUpperCase('tr-TR');
    const lowerWord = normalizedWord.toLocaleLowerCase('tr-TR');
    if (preserveWords.has(upperWord)) return upperWord;
    if (lowerWords.has(lowerWord)) return lowerWord;

    return lowerWord.charAt(0).toLocaleUpperCase('tr-TR') + lowerWord.slice(1);
}

function titleCaseName(value) {
    return String(value || '')
        .trim()
        .split(/(\s+|[-'])/)
        .map(part => {
            if (/^\s+$/.test(part) || part === '-' || part === "'") return part;
            return titleCaseWord(part);
        })
        .join('');
}

function formatArtistTrackValue(value) {
    return titleCaseName(value)
        .replace(/\b(feat|ft)\.*\b\.*/gi, 'feat.')
        .replace(/feat\.+/gi, 'feat.')
        .replace(/\s*&\s*/g, ' & ')
        .replace(/\s+/g, ' ')
        .trim();
}

function getOutputArtistTrack(artistRaw, trackRaw) {
    if (!shouldFormatArtistTrack()) {
        return {
            artist: String(artistRaw || ''),
            track: String(trackRaw || '')
        };
    }

    return {
        artist: formatArtistTrackValue(artistRaw),
        track: formatArtistTrackValue(trackRaw)
    };
}

function formatArtistForOutput(value) {
    return formatArtist(value);
}

function formatTrackForOutput(value) {
    return String(value || '').trim();
}

function clearPreviewSelection() {
    document
        .querySelectorAll('#previewTable td.preview-selected')
        .forEach(cell => cell.classList.remove('preview-selected'));

    document.getElementById('previewTable')?.classList.remove('preview-selecting');
    PreviewSelection.mouseDown = false;
    PreviewSelection.selecting = false;
    PreviewSelection.startCol = null;
    PreviewSelection.endCol = null;
    PreviewSelection.startRow = null;
    PreviewSelection.endRow = null;
}

function getPreviewCellRow(cell) {
    return cell?.parentElement?.sectionRowIndex ?? -1;
}

function getPreviewCellFromEvent(event) {
    return event.target instanceof Element ? event.target.closest('tbody td') : null;
}

function renderPreviewSelection() {
    document
        .querySelectorAll('#previewTable td.preview-selected')
        .forEach(cell => cell.classList.remove('preview-selected'));

    if (
        PreviewSelection.startCol === null ||
        PreviewSelection.endCol === null ||
        PreviewSelection.startRow === null ||
        PreviewSelection.endRow === null
    ) {
        return;
    }

    const minRow = Math.min(PreviewSelection.startRow, PreviewSelection.endRow);
    const maxRow = Math.max(PreviewSelection.startRow, PreviewSelection.endRow);
    const minCol = Math.min(PreviewSelection.startCol, PreviewSelection.endCol);
    const maxCol = Math.max(PreviewSelection.startCol, PreviewSelection.endCol);

    document.querySelectorAll('#previewTable tbody tr').forEach((row, rowIndex) => {
        if (rowIndex < minRow || rowIndex > maxRow) return;

        for (let colIndex = minCol; colIndex <= maxCol; colIndex++) {
            const cell = row.cells[colIndex];
            if (cell) cell.classList.add('preview-selected');
        }
    });
}

function getSelectedPreviewText() {
    const cells = Array.from(document.querySelectorAll('#previewTable td.preview-selected'));
    if (!cells.length) return '';

    const rows = new Map();
    cells.forEach(cell => {
        const rowIndex = getPreviewCellRow(cell);
        if (!rows.has(rowIndex)) rows.set(rowIndex, []);
        rows.get(rowIndex).push(cell);
    });

    return Array.from(rows.entries())
        .sort(([rowA], [rowB]) => rowA - rowB)
        .map(([, rowCells]) => rowCells
            .sort((a, b) => a.cellIndex - b.cellIndex)
            .map(cell => cell.innerText)
            .join('\t')
        )
        .join('\n');
}

function setupPreviewTableSelection() {
    const previewTable = document.getElementById('previewTable');
    if (!previewTable) return;

    previewTable.addEventListener('mousedown', (event) => {
        const cell = getPreviewCellFromEvent(event);
        if (!cell || event.button !== 0) return;

        clearPreviewSelection();

        PreviewSelection.mouseDown = true;
        PreviewSelection.selecting = false;
        PreviewSelection.startCol = cell.cellIndex;
        PreviewSelection.endCol = cell.cellIndex;
        PreviewSelection.startRow = getPreviewCellRow(cell);
        PreviewSelection.endRow = PreviewSelection.startRow;
    });

    previewTable.addEventListener('mouseover', (event) => {
        if (!PreviewSelection.mouseDown) return;

        const cell = getPreviewCellFromEvent(event);
        if (!cell) return;

        const row = getPreviewCellRow(cell);
        const col = cell.cellIndex;
        const movedToAnotherCell = row !== PreviewSelection.startRow || col !== PreviewSelection.startCol;
        if (!movedToAnotherCell) return;

        PreviewSelection.selecting = true;
        previewTable.classList.add('preview-selecting');
        window.getSelection()?.removeAllRanges();

        PreviewSelection.endRow = getPreviewCellRow(cell);
        PreviewSelection.endCol = cell.cellIndex;
        renderPreviewSelection();
    });

    previewTable.addEventListener('selectstart', (event) => {
        if (PreviewSelection.selecting) {
            event.preventDefault();
        }
    });

    document.addEventListener('mouseup', () => {
        PreviewSelection.mouseDown = false;
        PreviewSelection.selecting = false;
        previewTable.classList.remove('preview-selecting');
    });

    document.addEventListener('copy', (event) => {
        const selectedText = getSelectedPreviewText();
        if (!selectedText) return;

        event.clipboardData.setData('text/plain', selectedText);
        event.preventDefault();
    });

    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
            if (!document.getElementById('batchDownloadModal')?.hidden) {
                closeBatchDownloadModal();
                return;
            }

            clearPreviewSelection();
        }
    });
}

function sanitizePreviewHtml(html) {
    const template = document.createElement('template');
    template.innerHTML = String(html || '');

    template.content
        .querySelectorAll('script, style, iframe, object, embed, link, meta')
        .forEach(node => node.remove());

    template.content.querySelectorAll('*').forEach(element => {
        Array.from(element.attributes).forEach(attribute => {
            const name = attribute.name.toLowerCase();
            const value = attribute.value.trim().toLowerCase();
            const unsafeUrl = ['href', 'src'].includes(name) && value.startsWith('javascript:');

            if (name.startsWith('on') || unsafeUrl) {
                element.removeAttribute(attribute.name);
            }
        });
    });

    return template.innerHTML;
}

function applyTheme(theme) {
    const nextTheme = theme === 'dark' ? 'dark' : 'light';
    const themeIcon = document.querySelector('#themeToggle i');

    document.documentElement.dataset.theme = nextTheme;
    localStorage.setItem('theme', nextTheme);

    if (themeIcon) {
        themeIcon.classList.toggle('fa-moon', nextTheme === 'light');
        themeIcon.classList.toggle('fa-sun', nextTheme === 'dark');
    }
}

function setupThemeToggle() {
    const themeToggle = document.getElementById('themeToggle');
    if (!themeToggle) return;

    applyTheme(localStorage.getItem('theme') || document.documentElement.dataset.theme || 'light');

    themeToggle.addEventListener('click', () => {
        const currentTheme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
        applyTheme(currentTheme === 'dark' ? 'light' : 'dark');
    });
}

function setupOutputLinks() {
    const output = document.getElementById('output');
    if (!output) return;

    output.addEventListener('click', (event) => {
        const link = event.target instanceof Element
            ? event.target.closest('a.isrc-output-link')
            : null;
        if (!link) return;

        event.preventDefault();
        window.open(link.href, '_blank', 'noopener,noreferrer');
    });
}

function properCaseText(value) {
    return String(value || '').replace(/[\p{L}\p{N}]+/gu, (word) => {
        const lowerWord = word.toLocaleLowerCase('tr-TR');
        return lowerWord.charAt(0).toLocaleUpperCase('tr-TR') + lowerWord.slice(1);
    });
}

function lineFirstCaseText(value) {
    return String(value || '')
        .split(/(\r\n|\n|\r)/)
        .map(part => {
            if (/^(?:\r\n|\n|\r)$/.test(part)) return part;

            const lowerLine = part.toLocaleLowerCase('tr-TR');
            return lowerLine.replace(/\p{L}/u, letter => letter.toLocaleUpperCase('tr-TR'));
        })
        .join('');
}

function isNodeInside(node, parent) {
    if (!node || !parent) return false;

    const element = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
    return element === parent || parent.contains(element);
}

function getEditableTextSelection() {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;

    const editables = [
        document.getElementById('output'),
        document.getElementById('textPreview')
    ].filter(Boolean);

    const editable = editables.find(element =>
        isNodeInside(selection.anchorNode, element) &&
        isNodeInside(selection.focusNode, element)
    );

    if (!editable) return null;

    return {
        editable,
        range: selection.getRangeAt(0),
        selection
    };
}

function applySelectedTextTransform(mode) {
    const selected = getEditableTextSelection();
    if (!selected) return;

    const selectedText = selected.selection.toString();
    if (!selectedText) return;

    const nextText = mode === 'line-first'
        ? lineFirstCaseText(selectedText)
        : properCaseText(selectedText);

    selected.range.deleteContents();
    const textNode = document.createTextNode(nextText);
    selected.range.insertNode(textNode);

    selected.range.setStartAfter(textNode);
    selected.range.collapse(true);
    selected.selection.removeAllRanges();
    selected.selection.addRange(selected.range);

    if (selected.editable.id === 'output') {
        selected.editable.setAttribute('data-user-modified', 'true');
        linkISRCInOutput();
    }
}

function setupTextTransformControls() {
    document.querySelectorAll('[data-text-transform]').forEach(button => {
        button.addEventListener('mousedown', (event) => {
            if (event.button !== 0) return;

            event.preventDefault();
            applySelectedTextTransform(button.dataset.textTransform);
        });
    });
}



// Sayfa yüklendiğinde API verilerini çek ve interface ayarlarını yap
document.addEventListener('DOMContentLoaded', function () {
    setupPreviewTableSelection();
    setupThemeToggle();
    setupOutputLinks();
    setupTextTransformControls();

    document.addEventListener('api-ready', () => {
      if (fileLoaded) {
        updateTagsInOutput();   // bu zaten genre ikonunu da güncelliyor
        updateIsrcStatusIcon(); // (opsiyonel)
      }
    });

    document.getElementById('labelSearchInput').addEventListener('input', () => {
    updateLabelInOutput(true);
    updateLabelStatusIcon(); // İkonu da kontrol et
});

    fallbackGenreSelect?.addEventListener('change', () => {
        fallbackGenre = fallbackGenreSelect.value.trim();
        updateTagsInOutput();
        updateGenreStatusIcon();
    });


    if (getEtiketlerData().length && getLabelsData().length) {
        const apiStatus = document.getElementById('apiStatus');
        apiStatus.classList.remove('missing', 'error');
        apiStatus.classList.add('ready');
        apiStatus.title = 'API bağlantısı başarılı!';
        //console.log('Hazır!');
    } else {
        const apiStatus = document.getElementById('apiStatus');
        apiStatus.classList.remove('ready', 'error');
        apiStatus.classList.add('missing');
        apiStatus.title = 'API verisi alınamadı!';
        //console.warn('API verileri henüz hazır değil.');
    }
});






// Satır indeksi artırma ve azaltma işlevleri
document.getElementById('increaseRowIndex').addEventListener('click', function () {
    updateRowIndex(rowIndex + 1);
});

document.getElementById('decreaseRowIndex').addEventListener('click', function () {
    if (rowIndex > 1) {
        updateRowIndex(rowIndex - 1);
    }
});

document.getElementById('textFileInput').addEventListener('change', function (e) {
    var file = e.target.files[0];

    if (!file) {
        alert('Lütfen bir metin veya Word dosyası seçin.');
        return;
    }

    var textPreviewDiv = document.getElementById('textPreview');

    if (file.name.endsWith('.txt')) {
        var reader = new FileReader();
        reader.onload = function (e) {
            var content = e.target.result;

            // İçeriği önizleme panelinde göster
            textPreviewDiv.innerText = content;

            // Sekmeleri göster
            switchTab('textPreviewTab');
        };

        reader.readAsText(file);
    } else if (file.name.endsWith('.docx')) {
        var reader = new FileReader();
        reader.onload = function (e) {
            var arrayBuffer = e.target.result;

            mammoth.convertToHtml({ arrayBuffer: arrayBuffer })
                .then(function (result) {
                    var html = result.value; // HTML olarak dönüşüm
                    var messages = result.messages; // Dönüşüm sırasında oluşan mesajlar

                    // İçeriği önizleme panelinde göster
                    textPreviewDiv.innerHTML = sanitizePreviewHtml(html);

                    // Sekmeleri göster
                    switchTab('textPreviewTab');
                })
                .catch(function (error) {
                    //console.error('Dosya dönüştürme hatası:', error);
                    alert('Word dosyası okunurken bir hata oluştu.');
                });
        };

        reader.readAsArrayBuffer(file);
    } else {
        alert('Lütfen .txt veya .docx uzantılı bir dosya seçin.');
    }
});

document.getElementById('fileInput').addEventListener('change', function (e) {
  if (!e.target.files || e.target.files.length === 0) return;
  resetOnNewExcel();   // ✅ yeni dosya → önceki label/genre temizlenir
  fileLoaded = true;
  renderOutputPreviewFromSelectedFile({ force: true });
});

function refreshOutputPreviewFromSelectedFile() {
    renderOutputPreviewFromSelectedFile({ force: true });
}

function updateRowIndex(nextRowIndex) {
    rowIndex = Math.max(1, nextRowIndex);
    document.getElementById('rowIndexDisplay').textContent = rowIndex;
    renderOutputPreviewFromSelectedFile({ force: true });
}

function getKlipInfoContent() {
    const output = document.getElementById('output');
    const content = output?.innerText || output?.textContent || '';
    return content.trim() ? content.replace(/\n/g, '\r\n') : '';
}

function createKlipInfoObjectUrl() {
    const content = getKlipInfoContent();
    if (!content) return '';

    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    return window.URL.createObjectURL(blob);
}

function readWorkbookFromFile(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();

        reader.onload = (event) => {
            try {
                const data = new Uint8Array(event.target.result);
                resolve(XLSX.read(data, { type: 'array' }));
            } catch (error) {
                reject(error);
            }
        };

        reader.onerror = () => reject(reader.error || new Error('Excel dosyası okunamadı.'));
        reader.readAsArrayBuffer(file);
    });
}

function revokeDragDownloadUrl() {
    if (!dragDownloadUrl) return;

    window.URL.revokeObjectURL(dragDownloadUrl);
    dragDownloadUrl = '';
}

function formatISRCForBackstageSearch(isrc) {
    const cleanISRC = String(isrc || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
    if (cleanISRC.length !== 12) return '';

    return [
        cleanISRC.slice(0, 2),
        cleanISRC.slice(2, 5),
        cleanISRC.slice(5, 7),
        cleanISRC.slice(7, 12)
    ].join('-');
}

function getISRCSearchUrl(isrc) {
    const formattedISRC = formatISRCForBackstageSearch(isrc);
    if (!formattedISRC) return '';

    return `https://www.believebackstage.com/catalog/manager?~formSubmitted=1&backstageMiscSearch=${encodeURIComponent(formattedISRC)}`;
}

function linkISRCInOutput() {
    const outputDiv = document.getElementById('output');
    const outputText = outputDiv?.innerText || '';
    if (!outputDiv || !outputText.trim()) return;

    const lines = outputText.replace(/\r\n/g, '\n').split('\n');
    const fragment = document.createDocumentFragment();

    lines.forEach((line, index) => {
        const isrcMatch = line.match(/^(ISRC:\s*)(.+)$/);
        const searchUrl = isrcMatch ? getISRCSearchUrl(isrcMatch[2].trim()) : '';

        if (searchUrl) {
            const link = document.createElement('a');
            link.href = searchUrl;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.className = 'isrc-output-link';
            link.textContent = isrcMatch[2].trim();

            fragment.append(document.createTextNode(isrcMatch[1]));
            fragment.append(link);
        } else {
            fragment.append(document.createTextNode(line));
        }

        if (index < lines.length - 1) {
            fragment.append(document.createElement('br'));
        }
    });

    outputDiv.replaceChildren(fragment);
}

window.linkISRCInOutput = linkISRCInOutput;

function normalizeKlipInfoFilePart(value) {
    const cleanValue = removeTurkishCharsAndSpaces(String(value || ''))
        .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
        .replace(/\.+$/g, '');

    return cleanValue || 'Bilinmeyen';
}

function createKlipInfoFileName(artist, trackTitle) {
    return `klipInfo+${normalizeKlipInfoFilePart(artist)}-${normalizeKlipInfoFilePart(trackTitle)}.txt`;
}

// Ortak işlev: Çıktı oluşturma işlemi
function createOutputData(worksheet, { row = rowIndex, syncUi = true } = {}) {

    const trackTitle = worksheet[`A${row}`]?.v || '';
    const artist = worksheet[`B${row}`]?.v || '';
    const albumTitle = worksheet[`C${row}`]?.v || '';
    const label = worksheet[`D${row}`]?.v || '';
    if (syncUi) setExcelLabel(label);
    const isrc = worksheet[`E${row}`]?.v || '';
    const upc = worksheet[`F${row}`]?.v || '';
    const genre = worksheet[`G${row}`]?.v || '';
    if (syncUi) {
        loadedGenre = genre;
        setExcelGenre(genre);
    }

    const releaseDate = worksheet[`H${row}`]?.v || '';
    const formattedReleaseDate = convertValueToString(releaseDate);
    const author = worksheet[`I${row}`]?.v || '';
    const composer = worksheet[`J${row}`]?.v || '';
    const arranger = worksheet[`K${row}`]?.v || '';
    const director = worksheet[`L${row}`]?.v || '';
    const typeOfRelease = worksheet[`M${row}`]?.v || '';
    const albumCoverStatus = worksheet[`N${row}`]?.v || '';
    const commentsStatus = worksheet[`O${row}`]?.v || '';
    const additionalDatas = worksheet[`P${row}`]?.v || '';

    const outputArtistTrack = getOutputArtistTrack(artist, trackTitle);
    const outputArtist = outputArtistTrack.artist;
    const outputTrackTitle = outputArtistTrack.track;
    if (syncUi) setCurrentFromSheet(outputArtist, outputTrackTitle);

    const formattedTrackTitle = formatTrackForOutput(outputTrackTitle);
    const formattedArtist = formatArtistForOutput(outputArtist);

    // Belirlenen fallback veya yüklenen genre'yi kullan
    const genreTags = syncUi ? getFinalGenreTags() : getGenreTagsFor(genre);

    const matchedLabelTitle = syncUi ? getFinalLabelTitle() : getLabelTitleFor(label);
    const formattedISRC = formatISRC(isrc);
    if (syncUi) {
        // Kaydediyoruz:
        formattedISRCGlobal = formattedISRC;
        // ISRC durum ikonunu güncelle:
        updateIsrcStatusIcon();
    }

    const titleStr = `${formattedArtist.trim()} - ${outputTrackTitle.trim()}`;
    const artistForTags = replaceFeatAndAnd(outputArtist);
    const mergedTagsForArtistAndTrackTitle = `,${artistForTags},${outputTrackTitle}`;
    const fileNameFormat = `${removeTurkishCharsAndSpaces(formattedArtist)}-${removeTurkishCharsAndSpaces(formattedTrackTitle)}`;
    const possesiveArtist = addPossessiveSuffix(formattedArtist);
    const description = generateDescription(possesiveArtist, label.trim(), albumTitle.trim(), outputTrackTitle.trim());
    const lyricsDescription = generateLyricsText(outputTrackTitle);
    const kunye = generateKunye(author, composer, arranger, director, lyricsDescription);
    const playlistLinks = generateLinks(genre);
    const artistWithoutTurkishChars = removeTurkishChars(formattedArtist);
    const trackWithoutTurkishChars = removeTurkishChars(formattedTrackTitle);
    const dynamicTags = [
        titleStr,
        formattedArtist,
        outputTrackTitle,
        artistWithoutTurkishChars,
        trackWithoutTurkishChars,
        `${artistWithoutTurkishChars} - ${trackWithoutTurkishChars}`
    ].join(',');
    const mergedTags = genreTags ? `${genreTags},${dynamicTags}` : dynamicTags;
    const hashTags = generateHashtags(outputArtist, outputTrackTitle);
    const searchURLs = generateSearchUrls(formattedArtist, outputTrackTitle);
    const socialMediaURLs = socialMediaLinks();

    const outputText = `Label: ${matchedLabelTitle}

Genre: ${genre}
Usage Policy:

ISRC: ${formattedISRC}
UPC: ${upc}

${mergedTagsForArtistAndTrackTitle}
${fileNameFormat}

${formattedArtist}
${outputTrackTitle}

Selamlar,

${titleStr}
Yayın Tarihi: ${formattedReleaseDate}

YouTube: 

Sevgiler.

İzlesene: 

Netd: http://www.netd.com

------------
${description}

${kunye}

*Facebook* ${socialMediaURLs.facebookUrl}
*Instagram* ${socialMediaURLs.instagramUrl}
*Twitter* ${socialMediaURLs.twitterUrl}
*Youtube* ${socialMediaURLs.youtubeUrl}
*Tiktok* ${socialMediaURLs.tiktokUrl}

${playlistLinks}

${hashTags}

${mergedTags}

${searchURLs.youtubeUrlCombined}
${searchURLs.youtubeUrlArtist}
${searchURLs.googleUrl}
${searchURLs.studioEditUrl}
${searchURLs.believeSearchURL}`;

    // İndir butonunun durumunu güncelleme (bu kısım doküman yükleme & etiket/label durumuna göre çalışıyor)
    if (syncUi) {
        downloadBtn.className = 'download-button';
        if (!fileLoaded) {
            downloadBtn.classList.add('missing');
        } else if (matchedLabelTitle && genreTags) {
            downloadBtn.classList.add('ready');
        } else {
            downloadBtn.classList.add('error');
        }
        updateLabelStatusIcon();
    }

    return {
        text: outputText,
        fileName: createKlipInfoFileName(formattedArtist, formattedTrackTitle),
        matchedLabelTitle,
        genreTags,
        row
    };
}

function createOutputText(worksheet, options) {
    return createOutputData(worksheet, options).text;
}



function renderOutputPreviewFromSelectedFile({ alertIfMissing = false, force = false } = {}) {
    const fileInput = document.getElementById('fileInput');
    const file = fileInput.files[0];

    if (!file) {
        if (alertIfMissing) alert('Lütfen bir Excel dosyası yükleyin.');
        return;
    }

    // Eğer kullanıcı düzenleme yaptıysa değiştirme!
    const userModified = document.getElementById('output').getAttribute('data-user-modified') === 'true';
    if (userModified && !force) {
        switchTab('outputTab');
        return;
    }

    const reader = new FileReader();
    reader.onload = function (e) {
        const data = new Uint8Array(e.target.result);
        const workbook = XLSX.read(data, { type: 'array' });

        const firstSheetName = workbook.SheetNames[0];
        const worksheet = workbook.Sheets[firstSheetName];

        const outputText = createOutputText(worksheet);
        document.getElementById('output').innerText = outputText;
        document.getElementById('output').setAttribute('data-user-modified', 'false');
        updateTagsInOutput();
        updateIsrcStatusIcon();
        
        previewMetadata(worksheet);
        switchTab('outputTab');
    };

    reader.readAsArrayBuffer(file);
}

function confirmKlipInfoDownloadIfNeeded() {
    const genreIcon = document.getElementById('genreStatusIcon');
    const labelIcon = document.getElementById('labelStatusIcon');
    const hasMissingOrError =
        genreIcon.classList.contains('missing') ||
        genreIcon.classList.contains('error') ||
        labelIcon.classList.contains('missing') ||
        labelIcon.classList.contains('error');

    if (hasMissingOrError) {
        const confirmDownload = confirm("Verilerde eksikler var. Yine de indirmek istiyor musunuz?");
        if (!confirmDownload) return false;
    }

    return true;
}

function getFirstWorksheet(workbook) {
    const firstSheetName = workbook.SheetNames[0];
    return firstSheetName ? workbook.Sheets[firstSheetName] : null;
}

function getWorksheetCellText(worksheet, row, col) {
    const address = XLSX.utils.encode_cell({ r: row - 1, c: col });
    const value = worksheet[address]?.v;
    return value === undefined || value === null ? '' : String(value).trim();
}

function getBatchCandidateRows(worksheet) {
    if (!worksheet?.['!ref']) return [];

    const range = XLSX.utils.decode_range(worksheet['!ref']);
    const firstDataRow = range.s.r + 2;
    const lastRow = range.e.r + 1;
    const rows = [];

    for (let row = firstDataRow; row <= lastRow; row++) {
        const trackTitle = getWorksheetCellText(worksheet, row, 0);
        const artist = getWorksheetCellText(worksheet, row, 1);

        if (trackTitle || artist) {
            rows.push({ row, trackTitle, artist });
        }
    }

    return rows;
}

function getUniqueFileName(fileName, usedNames) {
    const extensionIndex = fileName.lastIndexOf('.');
    const baseName = extensionIndex === -1 ? fileName : fileName.slice(0, extensionIndex);
    const extension = extensionIndex === -1 ? '' : fileName.slice(extensionIndex);
    const count = usedNames.get(fileName) || 0;

    usedNames.set(fileName, count + 1);
    if (count === 0) return fileName;

    return `${baseName}-${count + 1}${extension}`;
}

function setBatchModalOpen(open) {
    const modal = document.getElementById('batchDownloadModal');
    if (!modal) return;

    modal.hidden = !open;
    document.body.classList.toggle('modal-open', open);
}

function closeBatchDownloadModal() {
    setBatchModalOpen(false);
}

function updateBatchDownloadSummary() {
    const summary = document.getElementById('batchDownloadSummary');
    if (!summary) return;

    const selectedCount = document.querySelectorAll('#batchDownloadRows input[type="checkbox"]:checked').length;
    const totalCount = BatchDownload.rows.length;
    summary.textContent = `${selectedCount}/${totalCount} satır seçili`;
}

function syncBatchSelectAllState() {
    const selectAll = document.getElementById('batchSelectAll');
    const rowCheckboxes = Array.from(document.querySelectorAll('#batchDownloadRows input[type="checkbox"]'));
    if (!selectAll) return;

    const selectedCount = rowCheckboxes.filter(input => input.checked).length;
    selectAll.checked = rowCheckboxes.length > 0 && selectedCount === rowCheckboxes.length;
    selectAll.indeterminate = selectedCount > 0 && selectedCount < rowCheckboxes.length;
}

function renderBatchDownloadRows(rows) {
    const tbody = document.getElementById('batchDownloadRows');
    if (!tbody) return;

    tbody.replaceChildren();

    if (rows.length === 0) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 3;
        td.className = 'batch-empty';
        td.textContent = 'A veya B sütununda veri bulunan satır yok.';
        tr.append(td);
        tbody.append(tr);
        updateBatchDownloadSummary();
        syncBatchSelectAllState();
        return;
    }

    rows.forEach(item => {
        const tr = document.createElement('tr');

        const checkCell = document.createElement('td');
        const label = document.createElement('label');
        label.className = 'batch-check';

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = true;
        checkbox.dataset.row = String(item.row);
        checkbox.addEventListener('change', () => {
            syncBatchSelectAllState();
            updateBatchDownloadSummary();
        });

        const rowLabel = document.createElement('span');
        rowLabel.textContent = `Satır ${item.row}`;

        label.append(checkbox, rowLabel);
        checkCell.append(label);

        const trackCell = document.createElement('td');
        trackCell.textContent = item.trackTitle || '-';

        const artistCell = document.createElement('td');
        artistCell.textContent = item.artist || '-';

        tr.append(checkCell, trackCell, artistCell);
        tbody.append(tr);
    });

    syncBatchSelectAllState();
    updateBatchDownloadSummary();
}

async function openBatchDownloadModal() {
    const file = document.getElementById('fileInput')?.files?.[0];
    if (!file) {
        alert('Toplu indirme için önce bir Excel dosyası yükleyin.');
        return;
    }

    try {
        const workbook = await readWorkbookFromFile(file);
        const worksheet = getFirstWorksheet(workbook);

        BatchDownload.worksheet = worksheet;
        BatchDownload.rows = getBatchCandidateRows(worksheet);

        renderBatchDownloadRows(BatchDownload.rows);
        setBatchModalOpen(true);
    } catch (error) {
        alert(`Excel dosyası okunamadı: ${error instanceof Error ? error.message : String(error)}`);
    }
}

async function downloadSelectedBatchKlipInfos() {
    const ZipConstructor = window.JSZip;
    const saveFile = window.saveAs;

    if (!ZipConstructor || !saveFile) {
        alert('Toplu indirme için ZIP kütüphanesi yüklenemedi.');
        return;
    }

    const selectedRows = Array.from(document.querySelectorAll('#batchDownloadRows input[type="checkbox"]:checked'))
        .map(input => Number(input.dataset.row))
        .filter(Number.isFinite);

    if (!BatchDownload.worksheet || selectedRows.length === 0) {
        alert('İndirmek için en az bir satır seçin.');
        return;
    }

    const zip = new ZipConstructor();
    const usedNames = new Map();

    selectedRows.forEach(row => {
        const outputData = createOutputData(BatchDownload.worksheet, { row, syncUi: false });
        const fileName = getUniqueFileName(outputData.fileName, usedNames);

        zip.file(fileName, outputData.text.replace(/\n/g, '\r\n'));
    });

    const blob = await zip.generateAsync({ type: 'blob' });
    saveFile(blob, 'klipInfo-toplu.zip');
    closeBatchDownloadModal();
}

function downloadKlipInfo() {
    const outputContent = getKlipInfoContent();

    if (!outputContent) {
        alert('Önizleme panelinde içerik bulunamadı.');
        return;
    }

    if (!confirmKlipInfoDownloadIfNeeded()) return;

    const url = createKlipInfoObjectUrl();
    const a = document.createElement('a');
    a.href = url;
    a.download = 'klipInfo.txt';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.URL.revokeObjectURL(url);
}

function setKlipInfoDragImage(event) {
    const dragImage = document.createElement('div');
    dragImage.className = 'klip-info-drag-image';
    dragImage.innerHTML = '<i class="fa-solid fa-file-lines"></i><span>klipInfo.txt</span>';
    document.body.appendChild(dragImage);

    event.dataTransfer.setDragImage(dragImage, 28, 18);
    window.setTimeout(() => dragImage.remove(), 0);
}

function startKlipInfoDrag(event) {
    const content = getKlipInfoContent();
    if (!content) {
        event.preventDefault();
        return;
    }

    revokeDragDownloadUrl();
    dragDownloadUrl = createKlipInfoObjectUrl();
    if (!dragDownloadUrl) {
        event.preventDefault();
        return;
    }

    event.dataTransfer.effectAllowed = 'copy';
    event.dataTransfer.setData('DownloadURL', `text/plain:klipInfo.txt:${dragDownloadUrl}`);
    event.dataTransfer.setData('text/plain', content);
    setKlipInfoDragImage(event);
}

function endKlipInfoDrag() {
    setTimeout(revokeDragDownloadUrl, 30000);
}

function bindKlipInfoDownloadControl(element) {
    if (!element) return;

    element.addEventListener('click', downloadKlipInfo);
    element.addEventListener('dragstart', startKlipInfoDrag);
    element.addEventListener('dragend', endKlipInfoDrag);
}

bindKlipInfoDownloadControl(document.getElementById('processButton'));
bindKlipInfoDownloadControl(document.getElementById('previewDownloadRail'));

document.getElementById('batchDownloadButton')?.addEventListener('click', openBatchDownloadModal);
document.getElementById('closeBatchDownloadModal')?.addEventListener('click', closeBatchDownloadModal);
document.getElementById('cancelBatchDownload')?.addEventListener('click', closeBatchDownloadModal);
document.getElementById('batchDownloadModal')?.addEventListener('mousedown', (event) => {
    if (event.target === event.currentTarget) {
        closeBatchDownloadModal();
    }
});
document.getElementById('batchSelectAll')?.addEventListener('change', (event) => {
    const checked = event.currentTarget.checked;
    document
        .querySelectorAll('#batchDownloadRows input[type="checkbox"]')
        .forEach(input => {
            input.checked = checked;
        });

    syncBatchSelectAllState();
    updateBatchDownloadSummary();
});
document.getElementById('confirmBatchDownload')?.addEventListener('click', () => {
    downloadSelectedBatchKlipInfos().catch(error => {
        alert(`Toplu indirme hazırlanamadı: ${error instanceof Error ? error.message : String(error)}`);
    });
});



function formatTrackTitle(value) {
    // Türkçe karakterlerin büyük/küçük dönüşümleri için harita
    const turkishMap = {
        'i': 'İ', 'ş': 'Ş', 'ğ': 'Ğ', 'ü': 'Ü', 'ö': 'Ö', 'ç': 'Ç',
        'ı': 'I', 'İ': 'i', 'Ş': 'ş', 'Ğ': 'ğ', 'Ü': 'ü', 'Ö': 'ö', 'Ç': 'ç'
    };

    value = value.trim();

    value = value.split(' ').map(function(word) {
        if (word.length > 0) {
            let firstChar = word.charAt(0);
            let rest = word.substring(1);

            // İlk karakteri büyük harfe dönüştürürken Türkçe harfleri göz önünde bulundur
            firstChar = turkishMap[firstChar] !== undefined ? turkishMap[firstChar].toUpperCase() : firstChar.toUpperCase();

            // Kalan harfleri küçük harfe dönüştürürken Türkçe harfleri göz önünde bulundur
            rest = rest.toLowerCase().split('').map(char => {
                return turkishMap[char] !== undefined ? turkishMap[char].toLowerCase() : char;
            }).join('');

            return firstChar + rest;
        } else {
            return word;
        }
    }).join(' ');

    return value;
}
/*
function lookupGenreTags(genre) {
    const entry = etiketlerData.find(item => item.genre.toLowerCase() === genre.toLowerCase());
    const icon = document.getElementById('genreStatusIcon');

    if (entry && entry['merge-tags']) {
        icon.classList.add('ready');
        icon.classList.remove('missing');
        icon.title = 'Etiket bulundu!';
        return entry['merge-tags'];
    } else {
        icon.classList.add('missing');
        icon.classList.remove('ready');
        icon.title = 'Etiket bulunamadı!';
        return '';
    }
}
*/
/*function lookupLabelTitle(label) {
    const labelsData = getLabelsData(); // ✅ Güncel API'den al
    const entry = labelsData.find(item => item.descriptionTitle.toLowerCase() === label.toLowerCase());
    const icon = document.getElementById('labelStatusIcon');

    if (entry && entry.labelTitle) {
        icon.classList.add('ready');
        icon.classList.remove('missing');
        icon.title = 'Label bulundu!';
        return entry.labelTitle;
    } else {
        icon.classList.add('missing');
        icon.classList.remove('ready');
        icon.title = 'Label bulunamadı!';
        return '';
    }
}*/
/*
function searchByLabel(label) {
    const results = labelsData.filter(item => item.labelTitle.toLowerCase().includes(label.toLowerCase()));
    return results.length > 0 ? results : [];
}*/

/* Bu fonksiyonla ISRC formatlanır ve geçerliliği kontrol edilir*/
/**
 * ISRC kodunu formatlar ve geçerliliğini kontrol eder.
 * Eğer gelen değer string değilse, önce stringe çevirir.
/**
 * ISRC kodunu alfanümerik karakterlere indirger, gereksiz boşluk ve farklı biçimdeki tireleri normal tire haline getirir,
 * ardından standart formata (XX-XXX-XX-XXXXX) çevirir.
 *
 * @param {any} value - Girdi olarak gelen ISRC değeri
 * @returns {string} - Standart formata dönüştürülmüş ISRC veya hata mesajı
 */
function formatISRC(value) {
    // Gelen değeri stringe çevir
    value = String(value);
    
    // Tüm boşluk karakterlerini kaldır
    value = value.replace(/\s+/g, '');
    
    // " - ", "- " ve " -" gibi varyantları standart "-" haline getir:
    // Bu, bir veya birden fazla boşluk, tire ve yine boşluk kombinasyonlarını "-" ile değiştirir.
    value = value.replace(/(\s*-\s*)/g, '-');

    // Sadece alfanümerik karakterleri ve tireleri koru (ISRC için başka karakterlere gerek yok)
    value = value.replace(/[^A-Z0-9-]/gi, '');
    
    // Tamamen büyük harfe çevir
    value = value.toUpperCase();
    
    // Sadece alfanümerik karakterleri elde et (tireleri kaldır)
    const alphanumOnly = value.replace(/-/g, '');
    
    // Alfanümerik karakterlerin sayısı 12 değilse hata döndür
    if (alphanumOnly.length !== 12) {
        return 'Geçersiz ISRC formatı';
    }
    
    // Standart ISRC formatına dönüştür: XX-XXX-XX-XXXXX
    // İlk 2 karakter = ülke kodu, sonraki 3 = kayıt kuruluşu, sonraki 2 = yıl, sonraki 5 = sıra numarası.
    const country = alphanumOnly.slice(0, 2);
    const registrant = alphanumOnly.slice(2, 5);
    const year = alphanumOnly.slice(5, 7);
    const designation = alphanumOnly.slice(7, 12);
    const formattedISRC = `${country}${registrant}${year}${designation}`;
    
    return formattedISRC;
}



/* Bu fonksiyonla sanatçı adları etiket için ayrıştırılır */
function replaceFeatAndAnd(value) {
    // RegExp kullanarak "feat.", "feat", "&", "and" ifadelerini yakalayalım ve "," ile değiştirelim
    return value.replace(/\b(feat\.?|&|and)\b/gi, ',');
}

/* Bu fonksiyonla türkçe karakterler ve boşluklar silinir */
function removeTurkishCharsAndSpaces(value) {
    // Türkçe karakterleri İngilizce karşılıklarına dönüştür
    const turkishMap = {
        'ç': 'c', 'Ç': 'C',
        'ğ': 'g', 'Ğ': 'G',
        'ı': 'i', 'I': 'I',
        'ö': 'o', 'Ö': 'O',
        'ş': 's', 'Ş': 'S',
        'ü': 'u', 'Ü': 'U'
    };
    
    value = value.replace(/[çğıöşüÇĞIÖŞÜ]/g, function(match) {
        return turkishMap[match];
    });

    // Boşlukları kaldır
    value = value.replace(/\s+/g, '');

    return value;
}

function formatArtist(value) {
    // Başındaki ve sonundaki boşlukları temizle
    value = value.trim();

    // "ft", "feat", "Feat", "FEAT", "ft." gibi varyantları " feat." olarak değiştirelim
    value = value.replace(/\s(ft\.?|feat\.?|FEAT\.?|FT\.?)\s/gi, ' feat. ');

    // Feat. ifadesini değiştirdikten sonra başındaki ve sonundaki ekstra boşlukları bir kez daha temizle
    value = value.trim();

    return value;
}

/* Bu fonksiyon sanatçı adına iyelik eki ekler*/
function addPossessiveSuffix(artistName) {
    // Son harfi ve son harften önceki ilk sesli harfi belirle
    const lastChar = artistName.slice(-1).toLowerCase();
    const vowels = 'aeıioöuü';
    
    // Son harften önceki ilk sesli harfi bulmak için geriye doğru arama yap
    let lastVowel = '';
    for (let i = artistName.length - 1; i >= 0; i--) {
        if (vowels.includes(artistName[i].toLowerCase())) {
            lastVowel = artistName[i].toLowerCase();
            break;
        }
    }

    // Son harf sesli ise
    if (vowels.includes(lastChar)) {
        if (lastChar === 'e' || lastChar === 'i') {
            return artistName + "'nin";
        } else if (lastChar === 'a' || lastChar === 'ı') {
            return artistName + "'nın";
        } else if (lastChar === 'o' || lastChar === 'u') {
            return artistName + "'nun";
        } else if (lastChar === 'ö' || lastChar === 'ü') {
            return artistName + "'nün";
        }
    } else {
        // Son harf sessiz ise
        if (lastVowel === 'o' || lastVowel === 'u') {
            return artistName + "'un";
        } else if (lastVowel === 'a' || lastVowel === 'ı') {
            return artistName + "'ın";
        } else if (lastVowel === 'e' || lastVowel === 'i' || lastVowel === 'ö') {
            return artistName + "'in";
        } else if (lastVowel === 'ü') {
            return artistName + "'ün";
        }
    }

    // Eğer son harfi veya son sesli harfi bulamazsa, varsayılan olarak "nin" ekler
    return artistName + "'nin";
}

/* Bu fonksiyon açıklama satırını oluşturur*/
function generateDescription(value1, value2, value3, value4) {
    // Checkbox'ların durumunu kontrol et
    var isSingle = document.getElementById('isSingleCheckbox').checked;
    var is4K = document.getElementById('is4KCheckbox').checked;

    // Eğer Single seçili değilse
    if (!isSingle) {
        if (!is4K) {
            return `${value1}, ${value2} etiketiyle yayınlanan "${value3}" albümünde yer alan "${value4}" isimli şarkısı, video klibiyle netd müzik'te.`;
        } else {
            return `${value1}, ${value2} etiketiyle yayınlanan "${value3}" albümünde yer alan "${value4}" isimli şarkısı, 4K çözünürlüğünde video klibiyle netd müzik'te.`;
        }
    } else {
        // Eğer Single seçiliyse
        if (is4K) {
            return `${value1}, ${value2} etiketiyle yayınlanan "${value4}" isimli tekli çalışması, 4K çözünürlüğünde video klibiyle netd müzik'te.`;
        } else {
            return `${value1}, ${value2} etiketiyle yayınlanan "${value4}" isimli tekli çalışması, video klibiyle netd müzik'te.`;
        }
    }
}

/* Bu fonksiyon künyeyi oluşturur */
function generateKunye(author, composer, arranger, director, lyricsText) {
    let kunye = '';

    if (author && composer && author === composer) {
        kunye += `Söz & Müzik: ${author}\n`;
    } else {
        if (author) {
            kunye += `Söz: ${author}\n`;
        }
        if (composer) {
            kunye += `Müzik: ${composer}\n`;
        }
    }

    if (arranger) {
        kunye += `Düzenleme: ${arranger}\n`;
    }

    if (director) {
        kunye += `Yönetmen: ${director}\n`;
    }

    if (lyricsText) {
        kunye += `\n${lyricsText}`;
    }

    return kunye.trim();
}

function generateLyricsText(trackTitle) {
    var hasLyrics = document.getElementById('hasLyricsCheckbox').checked;
    const cleanTrackTitle = String(trackTitle || '').trim();

    if (hasLyrics && cleanTrackTitle) {
        return `"${cleanTrackTitle}" şarkı sözleri ile`;
    } else {
        return '';
    }
}

/* Bu fonksiyon ile playlist linkleri oluşturulur */
function generateLinks(genre) {
    // Metni oluştur
    let links = `netd müzik'te bu ay http://bit.ly/nd-eniyi\nYeni Hit Şarkılar http://bit.ly/nd-yenihit`;

    return links;
}
/*
function getMergedTags(genre, fallbackGenre) {
    let genreMatch = etiketlerData.find(item =>
        item.genre.toLowerCase() === genre.toLowerCase() && item['merge-tags']
    );

    if ((!genreMatch || !genreMatch['merge-tags']) && fallbackGenre) {
        genreMatch = etiketlerData.find(item =>
            item.genre.toLowerCase() === fallbackGenre.toLowerCase() && item['merge-tags']
        );
    }

    if (genreMatch && genreMatch['merge-tags']) {
        return genreMatch['merge-tags']
            .split(',')
            .map(tag => tag.trim())
            .filter(tag => tag && !tag.toLowerCase().startsWith("genre:"))
            .join(', ');
    }

    return '';
}
*/


function removeTurkishChars(value) {
    // Türkçe karakterleri İngilizce karşılıklarına dönüştür
    const turkishMap = {
        'ç': 'c', 'Ç': 'C',
        'ğ': 'g', 'Ğ': 'G',
        'ı': 'i', 'I': 'I',
        'ö': 'o', 'Ö': 'O',
        'ş': 's', 'Ş': 'S',
        'ü': 'u', 'Ü': 'U'
    };
    
    value = value.replace(/[çğıöşüÇĞIÖŞÜ]/g, function(match) {
        return turkishMap[match];
    });

    return value;
}

function generateHashtags(artist, trackTitle) {
    const collaborationTerms = ["feat\\.", "feat", "&", "X", "ft\\.", "ft"];
    const regex = new RegExp(`\\b(${collaborationTerms.join('|')})\\b`, 'gi');

    let splitArtists = artist.split(regex).filter(item => !regex.test(item));
    let cleanArtists = splitArtists.map(artist => artist.trim());

    function sanitizeForHashtag(value) {
        return value.replace(/[^a-zA-Z0-9çğıöşüÇĞİÖŞÜ]/g, '').trim();
    }

    let independentHashtags = cleanArtists.map(artist => `#${sanitizeForHashtag(artist)}`).join(' ');
    let combinedArtistHashtag = `#${cleanArtists.map(artist => sanitizeForHashtag(artist)).join('')}`;
    let trackHashtag = `#${sanitizeForHashtag(trackTitle)}`;
    let trackHashtagNoHash = `${sanitizeForHashtag(trackTitle)}`; // Başında # olmadan

    return `${independentHashtags} ${trackHashtag} ${combinedArtistHashtag}${trackHashtagNoHash}`;
}

function generateSearchUrls(artist, trackTitle) {
    // Google ve YouTube arama URL'lerinin temel formatları
    const googleSearchUrl = "https://www.google.com/search?q=";
    const youtubeSearchUrl = "https://www.youtube.com/results?search_query=";
    const studioEditUrl = "https://studio.youtube.com/video//edit";
    const believeSearchURL = "https://www.believebackstage.com/catalog/manager?~formSubmitted=1&backstageMiscSearch=";

    // Arama sorguları için artist ve trackTitle'ı birleştirme
    const queryArtist = encodeURIComponent(artist.trim());
    const queryTrackTitle = encodeURIComponent(trackTitle.trim());
    const queryCombined = encodeURIComponent(`${artist} - ${trackTitle}`.trim());

    // Google ve YouTube arama URL'lerini oluşturma
    const googleUrl = `${googleSearchUrl}${queryCombined}`;
    const youtubeUrlArtist = `${youtubeSearchUrl}${queryArtist}`;
    const youtubeUrlCombined = `${youtubeSearchUrl}${queryCombined}`;

    // URL'leri döndürme
    return {
        googleUrl: googleUrl,
        youtubeUrlArtist: youtubeUrlArtist,
        youtubeUrlCombined: youtubeUrlCombined,
    believeSearchURL: believeSearchURL,
    studioEditUrl: studioEditUrl
    };
}

// Metadata önizleme fonksiyonu
function previewMetadata(worksheet) {
    const previewTable = document.getElementById('previewTable');
    const previewTableHead = previewTable.querySelector('thead');
    const previewTableBody = previewTable.querySelector('tbody');
    clearPreviewSelection();
    previewTableHead.replaceChildren();
    previewTableBody.replaceChildren();

    if (!worksheet['!ref']) return;

    const range = XLSX.utils.decode_range(worksheet['!ref']);
    const headerRow = range.s.r;
    const dataRows = Math.max(0, range.e.r - headerRow);
    const limit = Number.isFinite(MAX_PREVIEW_ROWS) && MAX_PREVIEW_ROWS > 0 ? MAX_PREVIEW_ROWS : 2000;
    const lastRow = headerRow + Math.min(dataRows, limit);
    
    if (dataRows > limit) {
      console.warn(`Dosyada ${dataRows} satır var; yalnızca ilk ${limit} satır önizlenecek.`);
      //alert(`Uyarı: Dosyada ${dataRows} satır var. Performans için yalnızca ilk ${limit} satır önizlenecek.`);
    }
    
    function getCellText(row, col) {
        const cellAddress = XLSX.utils.encode_cell({ r: row, c: col });
        const cell = worksheet[cellAddress];
        if (!cell) return '';
        return String(cell.w ?? cell.v ?? '');
    }

    const headerElement = document.createElement('tr');
    for (let col = range.s.c; col <= range.e.c; col++) {
        const cell = document.createElement('th');
        cell.textContent = getCellText(headerRow, col);
        headerElement.appendChild(cell);
    }
    previewTableHead.appendChild(headerElement);

    for (let row = headerRow + 1; row <= lastRow; row++) {
        const rowElement = document.createElement('tr');
        for (let col = range.s.c; col <= range.e.c; col++) {
            const cell = document.createElement('td');
            cell.textContent = getCellText(row, col);
            rowElement.appendChild(cell);
        }

        previewTableBody.appendChild(rowElement);
    }
}

function switchTab(tabId) {
    // Tüm sekme içeriklerini gizle
    document.querySelectorAll('.tab-content').forEach(function (content) {
        content.style.display = 'none';
        content.classList.remove('active');
    });

    document.querySelectorAll('.tab-button').forEach(function (button) {
        button.classList.toggle('active', button.dataset.tab === tabId);
    });

    // İstenen sekmeyi göster
    const tabContent = document.getElementById(tabId);
    if (tabContent) {
        tabContent.style.display = 'block';
        tabContent.classList.add('active');
    } else {
        //console.error(`Tab with ID "${tabId}" not found.`);
    }
}

document.querySelectorAll('.tab-button').forEach(button => {
    button.addEventListener('click', function () {
        const tabId = this.dataset.tab;
        switchTab(tabId);
    });
});

function socialMediaLinks () {
    // Sosyal medya linkleri
    const facebookUrl = "https://www.facebook.com/netdmuzik";
    const instagramUrl = "https://instagram.com/netdmuzik";
    const twitterUrl = "https://twitter.com/netdmuzik";
    const youtubeUrl = "https://www.youtube.com/@netdmuzik";
    const tiktokUrl = "https://www.tiktok.com/@netdmuzik";

    // URL'leri döndürme
    return {
        facebookUrl: facebookUrl,
        instagramUrl: instagramUrl,
        twitterUrl: twitterUrl,
        youtubeUrl: youtubeUrl,
        tiktokUrl: tiktokUrl
    };
}

function convertValueToString(value) {
    if (value instanceof Date) {
        // Eğer değer zaten bir Date nesnesiyse
        return value.toLocaleDateString('tr-TR');
    } else if (typeof value === 'number') {
        // Excel tarih numarasını tarihe çevir
        return convertExcelDate(value);
    } else {
        return String(value);
    }
}

function convertExcelDate(excelDate) {
    const excelBaseDate = new Date(1900, 0, 1); // 01.01.1900
    const convertedDate = new Date(excelBaseDate.getTime() + (excelDate - 2) * 24 * 60 * 60 * 1000); 
    // Excel'deki tarih 1900'den itibaren hesaplanır, düzeltme ile -2 ekliyoruz.

    // Tarihi 'dd.mm.yyyy' formatına çevirme
    const day = String(convertedDate.getDate()).padStart(2, '0');
    const month = String(convertedDate.getMonth() + 1).padStart(2, '0'); // Aylar 0'dan başlar
    const year = convertedDate.getFullYear();

    return `${day}.${month}.${year}`;
}

function handleExcelDrop(file) {
    resetOnNewExcel();
    fileLoaded = true;
    // Dosyayı fileInput'a manuel olarak ata
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    document.getElementById('fileInput').files = dataTransfer.files;

    const reader = new FileReader();
    reader.onload = function (e) {
      const data = new Uint8Array(e.target.result);
      const workbook = XLSX.read(data, { type: 'array' });
      const firstSheetName = workbook.SheetNames[0];
      const worksheet = workbook.Sheets[firstSheetName];
    
      const outputText = createOutputText(worksheet);  // setExcelGenre burada yapılır
      document.getElementById('output').innerText = outputText;
    
      // 👇 tag satırını şimdi üret (genreTags + statikler), sonra ikon
      updateTagsInOutput();
      updateGenreStatusIcon();
    
      previewMetadata(worksheet);
      switchTab('outputTab');
    };
    
    reader.readAsArrayBuffer(file);

}

function handleTextDrop(file) {
    const preview = document.getElementById('textPreview');

    if (file.name.endsWith('.txt')) {
        const reader = new FileReader();
        reader.onload = function (e) {
            preview.innerText = e.target.result;
            switchTab('textPreviewTab');
        };
        reader.readAsText(file);
    } 
    else if (file.name.endsWith('.docx')) {
        const reader = new FileReader();
        reader.onload = function (e) {
            const arrayBuffer = e.target.result;

            mammoth.convertToHtml({ arrayBuffer: arrayBuffer })
                .then(result => {
                    preview.innerHTML = sanitizePreviewHtml(result.value);
                    switchTab('textPreviewTab');
                })
                .catch(error => {
                    //console.error('Word dönüştürme hatası:', error);
                    alert('Word dosyası okunamadı.');
                });
        };
        reader.readAsArrayBuffer(file);
    }
    else if (file.name.endsWith('.pdf')) {
        alert('PDF desteklenmiyor!');
    }
}

function updateDescriptionSection() {
    const outputDiv = document.getElementById('output');
    let content = outputDiv.innerText;

    const isSingle = document.getElementById('isSingleCheckbox').checked;
    const is4K = document.getElementById('is4KCheckbox').checked;

    const headerMatch = content.match(/^\s*(.+)\n(.+)\n\nSelamlar,/m);
    const formattedArtist = headerMatch ? headerMatch[1].trim() : '';
    const trackTitle = headerMatch ? headerMatch[2].trim() : '';

    // Açıklama içinden label'ı çek
    const labelMatch = content.match(/,\s(.*?) etiketiyle yayınlanan/);
    const label = labelMatch ? labelMatch[1].trim() : '';

    let albumTitle = '';
    const albumMatch = content.match(/etiketiyle yayınlanan "(.*?)" albümünde yer alan/);
    const singleMatch = content.match(/etiketiyle yayınlanan "(.*?)" isimli tekli çalışması/);

    if (albumMatch) {
        albumTitle = albumMatch[1].trim();
    } else if (singleMatch) {
        albumTitle = singleMatch[1].trim();
    }

    const possessiveArtist = addPossessiveSuffix(formattedArtist);
    const newDescription = generateDescription(possessiveArtist, label, albumTitle, trackTitle);

    const descriptionRegex = /.+etiketiyle yayınlanan .*?netd müzik'te\./;
    content = content.replace(descriptionRegex, newDescription);

    outputDiv.innerText = content;
    linkISRCInOutput();
}



function toggleLyricsInfoInOutput() {
    const outputDiv = document.getElementById('output');
    const hasLyrics = document.getElementById('hasLyricsCheckbox').checked;
    const content = outputDiv.innerText;

    const lines = content.split('\n');
    const fbIndex = lines.findIndex(line => line.includes('*Facebook*'));

    if (fbIndex === -1) return; // Güvenlik: Facebook satırı yoksa işlem yapma

    const trackMatch = content.match(/^\s*(.+)\n(.+)\n\nSelamlar,/m);
    const trackTitle = trackMatch ? trackMatch[2].trim() : '';
    const lyricsLine = `"${trackTitle}" şarkı sözleri ile`;
    const lyricsLineRegex = /^".*?"\s*şarkı sözleri ile\.?$/;

    // Önce varsa daha önce eklenmiş lyricsLine'ı sil
    const existingIndex = lines.findIndex(line => lyricsLineRegex.test(line.trim()));
    if (existingIndex !== -1) {
        // Eğer bir üst satır da boşsa, onu da temizle
        if (existingIndex > 0 && lines[existingIndex - 1].trim() === '') {
            lines.splice(existingIndex - 1, 2); // boşluk + lyrics
        } else {
            lines.splice(existingIndex, 1);
        }
    }

    // Eğer checkbox işaretliyse yeniden ekle
    if (hasLyrics && trackTitle) {
        // Eklenmeden önce 2 satır yukarıya boşluk bırakıyoruz
        const insertIndex = fbIndex > 1 ? fbIndex - 1 : fbIndex;
        lines.splice(insertIndex, 0, '', lyricsLine); // boşluk + lyrics
    }

    outputDiv.innerText = lines.join('\n');
    linkISRCInOutput();
}


function updateTagsInOutput() {
  const outputDiv = document.getElementById('output');
  const content = outputDiv?.innerText || '';
  if (!outputDiv || !content.trim()) return;

  // 1) Genre etiketleri (tagManager.js’den gelir)
  const genreTags = getFinalGenreTags();

  // 2) Artist/Track’i DOĞRUDAN STATE’ten al
  const staticTags = buildArtistTrackTags(Current.artist, Current.track);

  // 3) Birleştir → sink-cleanup
  const newTagLine = [genreTags, staticTags].filter(Boolean).join(', ');
  const cleanedTagLine = dedupeCaseInsensitive(
    stripGenrePrefixTokens(
      tokenizeTags(newTagLine)
    )
  ).join(', ');

  // 4) Etiket satırını (# satırının 2 altı) temiz haliyle yaz
  const lines = content.split('\n');
  const hashtagIndex = lines.findIndex(line => line.trim().startsWith('#'));
  if (hashtagIndex === -1) return;

  const tagLineIndex = hashtagIndex + 2;
  if (tagLineIndex < lines.length) {
    lines[tagLineIndex] = cleanedTagLine;
  } else {
    lines.push('');
    lines.push(cleanedTagLine);
  }

  outputDiv.innerText = lines.join('\n');
  outputDiv.setAttribute('data-user-modified', 'false');
  linkISRCInOutput();
  updateGenreStatusIcon();
}

/*
function updateGenreIconStatus(mergedTags) {
    const genreStatusIcon = document.getElementById("genreStatusIcon");

    genreStatusIcon.classList.remove('ready', 'error', 'missing');
    if (mergedTags && mergedTags.trim() !== '') {
        genreStatusIcon.classList.add('ready');
        genreStatusIcon.title = 'Etiket bulundu!';
    } else {
        genreStatusIcon.classList.add('error');
        genreStatusIcon.title = 'Etiket bulunamadı!';
    }
}*/




// "Backstage to Metadata" butonunun işlevi
async function generateExcel() {
    try {
        // Panodan veriyi al
        const clipboardText = await navigator.clipboard.readText();
        const lines = clipboardText.split("\n");

        // Track # etiketi kontrolü
        if (!lines.some(line => line.includes("Track #"))) {
            alert("Invalid data format: 'Track #' not found!");
            return;
        }

        // Başlıklar
        const headers = [
            "ESER / SES DOSYASI ADI", "SANATÇI", "ALBUM ADI", "YAPIM ŞİRKETİ",
            "ISRC", "UPC", "Eser Tarzı", "Yayın Tarihi", "SÖZ", "MÜZİK", 
            "DÜZENLEME", "KLİP YÖNETMENİ", "TÜRÜ", "ALBUM KAPAĞI (var/yok)", 
            "Yorumlar", "Ekran Görüntüsü", "Şarkı Sözleri", "Açıklama"
        ];
        const rows = [];

        // Albüm bilgileri
        let albumTitle = lines[0].trim();
        let artistName = lines[1].trim();
        let upc = null;
        let label = null;

        // Anahtar kelimelerle veri bulma
        const matchPatterns = {
            "Plak Şirketi": /Plak şirketi\t(.*)/,
            "UPC": /UPC\t(.*)/
        };

        // Track başlığı ve sütun indekslerini bulmak için değişkenler
        let isTrackSection = false;
        let trackHeaders = [];

        // Panodaki veriyi işleme
        lines.forEach((line, index) => {
            // Statik veriler (Plak Şirketi, UPC) için eşleştirme
            for (const [key, regex] of Object.entries(matchPatterns)) {
                const match = line.match(regex);
                if (match) {
                    if (key === "Plak Şirketi") label = match[1].trim();
                    if (key === "UPC") upc = match[1].trim();
                }
            }

            // Track verileri için başlıkları algılama
            if (line.startsWith("Track #")) {
                isTrackSection = true;
                trackHeaders = line.split("\t").map(header => header.trim());
            } else if (isTrackSection) {
                // Sütun başlıklarına göre dinamik veri çekme
                const values = line.split("\t");
                const trackRow = {};
                trackHeaders.forEach((header, i) => {
                    trackRow[header] = values[i]?.trim() || "";
                });

                // Zorunlu alanların kontrolü
                if (!trackRow["Track title"] || !trackRow["Artist"] || !trackRow["ISRC"]) {
                    //console.warn("Skipping invalid track data due to missing required fields.");
                    return;
                }

                // Track Title düzenlemeleri
                let trackTitle = trackRow["Track title"]
                    .replace("Explicit", "") // Explicit'i kaldır
                    .replace(/\(.*\)/g, "")  // Parantezleri kaldır
                    .trim();

                // Feat. kontrolü
                const featMatch = trackTitle.match(/feat\. (.*)/i);
                if (featMatch) {
                    const featArtist = featMatch[1].trim();
                    trackTitle = trackTitle.replace(/feat\. (.*)/i, "").trim();
                    trackRow["Artist"] += ` feat. ${featArtist}`;
                }

                // Excel'e eklenecek veriler
                rows.push([
                    trackTitle, // ESER / SES DOSYASI ADI
                    trackRow["Artist"], // SANATÇI
                    albumTitle, // ALBUM ADI
                    label, // YAPIM ŞİRKETİ
                    trackRow["ISRC"], // ISRC
                    upc, // UPC
                    trackRow["Genre #1"], // Eser Tarzı
                    "", // Yayın Tarihi
                    trackRow["Authors"] || "", // SÖZ
                    trackRow["Composers"] || "", // MÜZİK
                    "", // DÜZENLEME
                    "", // KLİP YÖNETMENİ
                    "", // TÜRÜ
                    "", // ALBUM KAPAĞI (var/yok)
                    "", // Yorumlar
                    "", // Ekran Görüntüsü
                    "", // Şarkı Sözleri
                    ""  // Açıklama
                ]);
            }
        });

        if (rows.length === 0) {
            alert("No track data found!");
            return;
        }

        // Excel dosyası oluşturma
        const wb = XLSX.utils.book_new();
        const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
        XLSX.utils.book_append_sheet(wb, ws, "Metadata");

        // Excel dosyasını indir
        const wbout = XLSX.write(wb, { bookType: "xlsx", type: "binary" });
        const blob = new Blob([s2ab(wbout)], { type: "application/octet-stream" });
        saveAs(blob, "netd-bs-metadata.xlsx");
    } catch (err) {
        alert("Error reading clipboard or generating file: " + err.message);
    }
}


function s2ab(s) {
    const buf = new ArrayBuffer(s.length);
    const view = new Uint8Array(buf);
    for (let i = 0; i < s.length; i++) view[i] = s.charCodeAt(i) & 0xFF;
    return buf;
}

// "Backstage to Metadata" butonuna tıklama olayını dinle
document.getElementById("backstageButton").addEventListener("click", generateExcel);

function isFileDrag(event) {
    return Array.from(event.dataTransfer?.types || []).includes('Files');
}

function setFileDropActive(active) {
    document.body.classList.toggle('file-drag-active', active);
}

function handleDroppedFile(file) {
    if (!file) return;

    const fileName = file.name.toLowerCase();

    if (fileName.endsWith('.xlsx') || fileName.endsWith('.xls') || fileName.endsWith('.ods')) {
        handleExcelDrop(file);
    } else if (fileName.endsWith('.txt') || fileName.endsWith('.docx') || fileName.endsWith('.pdf')) {
        handleTextDrop(file);
    } else {
        alert('Desteklenmeyen dosya türü: ' + fileName);
    }
}

// Sürükle bırak olayları
window.addEventListener('dragenter', function (event) {
    if (!isFileDrag(event)) return;

    event.preventDefault();
    fileDragDepth += 1;
    setFileDropActive(true);
});

window.addEventListener('dragover', function (event) {
    if (!isFileDrag(event)) return;

    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setFileDropActive(true);
});

window.addEventListener('dragleave', function (event) {
    if (!isFileDrag(event)) return;

    fileDragDepth = Math.max(0, fileDragDepth - 1);
    if (fileDragDepth === 0) {
        setFileDropActive(false);
    }
});

window.addEventListener('drop', function (event) {
    if (!isFileDrag(event)) return;

    event.preventDefault();
    fileDragDepth = 0;
    setFileDropActive(false);
    handleDroppedFile(event.dataTransfer.files[0]);
});

window.addEventListener('blur', function () {
    fileDragDepth = 0;
    setFileDropActive(false);
});
document.getElementById('is4KCheckbox').addEventListener('change', updateDescriptionSection);
document.getElementById('hasLyricsCheckbox').addEventListener('change', toggleLyricsInfoInOutput);
document.getElementById('formatTitleCaseCheckbox').addEventListener('change', refreshOutputPreviewFromSelectedFile);
document.getElementById('output').addEventListener('input', function () {
    this.setAttribute('data-user-modified', 'true');
});
document.getElementById('isSingleCheckbox').addEventListener('change', updateDescriptionSection);
function updateGenreStatusIcon() {
  const icon = document.getElementById("genreStatusIcon");

  // 1) Dosya yoksa gri
  if (!fileLoaded) {
    icon.classList.remove('ready', 'error');
    icon.classList.add('missing');
    icon.title = 'Excel dosyası yüklenmedi.';
    return;
  }

  // 2) API verisi gelmediyse -> hata demeyelim, gri kalsın
  const etiketler = (typeof getEtiketlerData === 'function') ? (getEtiketlerData() || []) : [];
  if (!Array.isArray(etiketler) || etiketler.length === 0) {
    icon.classList.remove('ready', 'error');
    icon.classList.add('missing');
    icon.title = 'API verisi yükleniyor...';
    return;
  }

  // 3) Artık final etiketleri hesapla
  const tags = getFinalGenreTags();
  if (tags && tags.trim() !== '') {
    icon.classList.remove('missing', 'error');
    icon.classList.add('ready');
    icon.title = 'Etiket bulundu!';
  } else {
    icon.classList.remove('ready', 'missing');
    icon.classList.add('error');
    icon.title = 'Etiket bulunamadı!';
  }
}

function updateIsrcStatusIcon() {
    const isrcIcon = document.getElementById("isrcStatusIcon");
    if (!fileLoaded) {
        isrcIcon.classList.remove('ready', 'error');
        isrcIcon.classList.add('missing');
        isrcIcon.title = "Excel dosyası yüklenmedi.";
        return;
    }
    if (!formattedISRCGlobal || formattedISRCGlobal === "Geçersiz ISRC formatı") {
        isrcIcon.classList.remove('ready', 'missing');
        isrcIcon.classList.add('error');
        isrcIcon.title = "ISRC bulunamadı / geçersiz.";
    } else {
        isrcIcon.classList.remove('error', 'missing');
        isrcIcon.classList.add('ready');
        isrcIcon.title = "ISRC bulundu!";
    }
}

function resetOnNewExcel() {
  // LABEL: manuel seçim/input’u temizle + bellekteki excel label’ını sıfırla
  const labelInput = document.getElementById('labelSearchInput');
  if (labelInput) labelInput.value = '';
  setExcelLabel('');               // tagManager export’u
  updateLabelInOutput(true);       // boş değeri uygula
  updateLabelStatusIcon();         // ikonları güncelle

  // GENRE/TAGS: fallback seçimlerini sıfırla + ikon/metin güncelle
  const genreSelect = document.getElementById('fallbackGenreSelect');
  if (genreSelect) genreSelect.selectedIndex = 0; // "-- Tür Seçin --"
  setExcelGenre('');               // excel kaynaklı genre’ı sıfırla
  updateTagsInOutput();            // çıktıdaki etiket satırını yenile
  updateGenreStatusIcon();         // genre ikon durumunu yenile
}

