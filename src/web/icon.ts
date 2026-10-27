// The site's icon: a white "P" with a rising chart tick on the brand gradient. Served as the
// browser-tab icon (SVG) and, rendered to PNG, as the phone home-screen icon.

const shape = (rx: number) => `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
<stop offset="0" stop-color="#8b7cff"/><stop offset="1" stop-color="#5ad1ff"/></linearGradient></defs>
<rect width="64" height="64" rx="${rx}" fill="url(#g)"/>
<path d="M22 49V15h12.5a10.5 10.5 0 0 1 0 21H22" fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>
<path d="M37 50l6-7 4 3 7-9" fill="none" stroke="#b9ffcf" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/>`;

/** Rounded, for browser tabs and the page header. */
export const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${shape(14)}</svg>`;
/** Full square: phones round the corners of home-screen icons themselves. */
export const ICON_SQUARE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${shape(0)}</svg>`;
