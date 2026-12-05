// Ana sayfada "Veri yönetimi" düğmesini yalnızca düzenleme yetkisi olanlara gösterir.
// Yetki burada değil sunucuda (server/app.py) denetlenir; bu yalnızca görünürlük.
(async () => {
    const link = document.getElementById('dataAdminLink');
    if (!link) return;
    try {
        const res = await fetch('api/ben', { cache: 'no-store' });
        if (!res.ok) return;
        const me = await res.json();
        if (me.duzenleyebilir) link.hidden = false;
    } catch {
        // Sunucuya ulaşılamıyorsa düğme gizli kalır.
    }
})();
