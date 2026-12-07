// Lumen's mailer: a Google Apps Script web app that sends sign-in emails from your Gmail.
// Script Properties required: KEY (shared secret) and ALLOWED (comma-separated recipient addresses).
// Setup steps are in README.md.
function doPost(e) {
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty('KEY');
  var allowed = String(props.getProperty('ALLOWED') || '').toLowerCase().split(',').map(function (a) { return a.trim(); });
  var m = JSON.parse(e.postData.contents);

  if (!key || m.key !== key) return reply(false);
  var to = String(m.to || '').trim().toLowerCase();
  if (!to || allowed.indexOf(to) === -1) return reply(false);

  MailApp.sendEmail({ to: to, subject: m.subject, body: m.text, htmlBody: m.html, name: 'Lumen' });
  return reply(true);
}

function reply(ok) {
  return ContentService.createTextOutput(JSON.stringify({ ok: ok })).setMimeType(ContentService.MimeType.JSON);
}
