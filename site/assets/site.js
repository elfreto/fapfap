// « Gérer les cookies » : ouvre la fenêtre d'information (le site ne dépose aucun cookie).
document.addEventListener("click", (e) => {
  const link = e.target instanceof Element ? e.target.closest("[data-cookies]") : null;
  if (!link) return;
  e.preventDefault();
  document.getElementById("cookies")?.showModal();
});
