// Opens and closes the sidebar menu.

export function initSidebar() {
	const menu = document.getElementById('sidebarMenu');
	const openBtn = document.getElementById('sidebarOpen');
	const closeBtn = document.getElementById('sidebarClose');
	const overlay = document.getElementById('sidebarOverlay');

	const setOpen = (open) => {
		menu.classList.toggle('active', open);
		overlay.classList.toggle('active', open);
	};

	openBtn.addEventListener('click', () => setOpen(true));
	closeBtn.addEventListener('click', () => setOpen(false));
	overlay.addEventListener('click', () => setOpen(false));

	// Close the sidebar when pressing Escape.
	document.addEventListener('keydown', (event) => {
		if (event.key === 'Escape') {
			setOpen(false);
		}
	});
}