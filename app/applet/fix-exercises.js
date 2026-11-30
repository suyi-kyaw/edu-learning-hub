const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');

const jsonPath = path.join(__dirname, 'data', 'lessons.json');
if (fs.existsSync(jsonPath)) {
  const raw = fs.readFileSync(jsonPath, 'utf8');
  const data = JSON.parse(raw);
  if (data && data.sheets && Array.isArray(data.sheets.Exercises)) {
    data.sheets.Exercises.forEach(ex => {
      const gid = String(ex.groupId || '').trim().toLowerCase();
      const t = String(ex.type || '').trim().toLowerCase();
      if (gid === 'part-2' || t === 'shared-text-match') {
        ex.type = 'shared-text-match';
        ex.optionAImage = '';
        ex.optionBImage = '';
        ex.optionCImage = '';
        ex.optionDImage = '';
        ex.optionEImage = '';
      }
    });
    data.updatedAt = new Date().toISOString();
    fs.writeFileSync(jsonPath, JSON.stringify(data, null, 2), 'utf8');
    console.log('Updated data/lessons.json successfully.');

    // Also update lessons.xlsx
    const wb = XLSX.utils.book_new();
    const sheetNames = data.sheetNames || ['Lessons', 'Vocabulary', 'Writing', 'Exercises', 'Games', 'Pronunciation'];
    sheetNames.forEach(name => {
      const rows = data.sheets[name] || [];
      const ws = XLSX.utils.json_to_sheet(rows);
      XLSX.utils.book_append_sheet(wb, ws, name);
    });
    const metaWs = XLSX.utils.json_to_sheet([{ key: 'updatedAt', value: data.updatedAt }], { header: ['key', 'value'] });
    XLSX.utils.book_append_sheet(wb, metaWs, '_Meta');
    XLSX.writeFile(wb, path.join(__dirname, 'data', 'lessons.xlsx'));
    console.log('Updated data/lessons.xlsx successfully.');
  }
}
