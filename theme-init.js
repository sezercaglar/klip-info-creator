// Sayfa cizilmeden once kayitli temayi uygular (yanip sonmeyi onler). CSP satir ici betige izin vermedigi icin ayri dosya.
(() => {
    const theme = localStorage.getItem('theme') || 'light';
    document.documentElement.dataset.theme = theme;
})();
