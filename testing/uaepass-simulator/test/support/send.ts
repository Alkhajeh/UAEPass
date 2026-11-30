/** Sends a GET, or a URL-encoded POST when form fields are given. */
export type Send = (url: URL, fields?: Record<string, string>) => Promise<Response>;
