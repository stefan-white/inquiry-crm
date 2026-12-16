// p is the personal binding and b is its managed copy. Both NetEase hostnames serve the same TLS mailbox service.
export const sameMailService = `(LOWER(TRIM(b.imap_host))=LOWER(TRIM(p.imap_host)) OR (b.imap_secure=1 AND b.imap_port=993
           AND LOWER(TRIM(b.imap_host)) IN ('imap.qiye.163.com','imaphz.qiye.163.com')
           AND LOWER(TRIM(p.imap_host)) IN ('imap.qiye.163.com','imaphz.qiye.163.com')))
         AND b.imap_port=p.imap_port AND b.imap_secure=p.imap_secure`;
