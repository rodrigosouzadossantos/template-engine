function escapeHTML(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .split('&').join('&amp;')
    .split('<').join('&lt;')
    .split('>').join('&gt;')
    .split('"').join('&quot;')
    .split("'").join('&#039;');
}

function onMount() {
  var thead = this.refs.headerRow;
  var tbody = this.refs.body;
  if (!thead || !tbody) return;

  var headAttr = this.getAttribute('head') || this._props.head || '';
  var colDefs = [];

  // Parse headers from the `head` attribute
  if (headAttr) {
    var headParts = headAttr.split('|');
    colDefs = headParts.map(function(part) {
      var trimmed = part.trim();
      var type = '';
      if (trimmed.indexOf(':') !== -1) {
        var segments = trimmed.split(':');
        trimmed = segments[0].trim();
        type = segments[1].trim();
      }
      return { label: trimmed, type: type };
    });

    var self = this;
    thead.innerHTML = colDefs
      .map(function(col) {
        return '<th>' + self.escapeHTML(col.label) + '</th>';
      })
      .join('');
  }

  // Parse rows from text content, splitting on newlines
  var PIPE = '\u0000';
  var rawContent = this.textContent || '';
  var rawLines = rawContent.split('\n');
  var rows = [];

  for (var i = 0; i < rawLines.length; i++) {
    var line = rawLines[i].trim();
    if (line && line.indexOf('|') !== -1) {
      rows.push(line);
    }
  }

  if (rows.length > 0) {
    var self = this;
    tbody.innerHTML = rows
      .map(function(row) {
        var safeRow = row.split('\\|').join(PIPE);
        var cells = safeRow.split('|');
        var renderedCells = cells
          .map(function(cell, idx) {
            var colType = colDefs[idx] ? colDefs[idx].type : '';
            var cls = colType
              ? ' class="cell-' + self.escapeHTML(colType) + '"'
              : '';
            var text = cell.split(PIPE).join('|').trim();
            return '<td' + cls + '>'
              + self.escapeHTML(text)
              + '</td>';
          })
          .join('');

        return '<tr>' + renderedCells + '</tr>';
      })
      .join('');
  }
}
