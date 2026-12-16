// Display-only comparison. Never use a formatting hint to satisfy INBOX
// coverage, merge messages or move a task. Compare bytes in the database so
// the coverage list doesn't have to fetch two entire message bodies per row.
export const folderBodyComparison = `CASE
  WHEN BINARY COALESCE(m.text_content,'')=BINARY a.text
    AND BINARY COALESCE(m.html_content,'')=BINARY a.html
    AND (LENGTH(a.text)>0 OR LENGTH(a.html)>0) THEN 'exact'
  WHEN LENGTH(m.html_content)>0 AND LENGTH(a.html)>0 AND (
    BINARY CONCAT(m.html_content,CHAR(10))=BINARY a.html OR
    BINARY m.html_content=BINARY CONCAT(a.html,CHAR(10))
  ) THEN CASE
    WHEN BINARY COALESCE(m.text_content,'')=BINARY a.text THEN 'newline'
    WHEN LENGTH(COALESCE(m.text_content,''))=0 AND LENGTH(a.text)>0 THEN 'extraText'
    ELSE 'different' END
  ELSE 'different' END`;

export const folderComparisonLabels = {
  exact: "收发信息和正文一致",
  newline: "纯文本一致，HTML 仅末尾相差一个换行",
  extraText: "HTML 仅末尾相差一个换行，只有副本存有纯文本，请对照查看",
  different: "收发信息相符，正文有差异，请对照查看",
};
