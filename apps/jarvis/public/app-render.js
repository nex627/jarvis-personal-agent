/**
 * 贾维斯 · AnyApp 通用渲染器（docs/265）
 *
 * 零依赖，浏览器全局：windw.JarvisApp。
 * 一份 schema → 列表 / 详情 / 表单，不为任何具体 app 写代码。
 */
(function (root) {
  'use strict';

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));

  const entityOf = (schema, key) => (schema.entities || {})[key] || null;
  const fieldOf = (schema, entityKey, key) => {
    const ent = entityOf(schema, entityKey);
    return ent ? ent.fields.find((f) => f.key === key) || null : null;
  };
  const primaryOf = (schema, entityKey) => {
    const ent = entityOf(schema, entityKey);
    return ent ? ent.fields.find((f) => f.primary === true) || ent.fields[0] : null;
  };
  const viewsOf = (schema, entityKey) => (schema.views || []).filter((v) => v.entity === entityKey);
  const detailViewOf = (schema, entityKey) => viewsOf(schema, entityKey).find((v) => v.type === 'detail') || null;
  const listViewOf = (schema, entityKey) => viewsOf(schema, entityKey).find((v) => v.type === 'list') || null;

  /** 单元格显示值。refs = { 目标实体: { rowId: 显示名 } } */
  function fmtValue(field, v, refs) {
    if (v === null || v === undefined || v === '') return '—';
    switch (field.type) {
      case 'money': {
        const n = Number(v);
        return '¥' + (Number.isInteger(n) ? n : n.toFixed(2));
      }
      case 'number':
        return String(Number(v));
      case 'bool':
        return v ? '是' : '否';
      case 'date':
        return String(v).slice(0, 10);
      case 'datetime':
        return String(v).slice(0, 16);
      case 'ref': {
        const map = (refs && refs[field.target]) || {};
        return map[v] || '—';
      }
      case 'tags':
        return Array.isArray(v) ? v.join(' · ') : String(v);
      default:
        return String(v);
    }
  }

  /** 收集某实体的 ref 字段 → 需要预先取回哪些实体的行（去重）。 */
  function refEntities(schema, entityKey) {
    const ent = entityOf(schema, entityKey);
    if (!ent) return [];
    return [...new Set(ent.fields.filter((f) => f.type === 'ref').map((f) => f.target))];
  }

  function renderList(el, schema, view, rows, refs, onRowClick) {
    const entKey = view.entity;
    const cols = (view.fields || []).map((k) => ({ key: k, field: fieldOf(schema, entKey, k) })).filter((c) => c.field);
    if (!rows.length) {
      el.innerHTML = '<div class="ae-empty">还没有记录，点右下角 + 添加一条</div>';
      return;
    }
    const weightOf = (f) => {
      if (f.type === 'date' || f.type === 'datetime') return 1.35;
      if (f.type === 'money' || f.type === 'number') return 0.9;
      if (f.type === 'select' || f.type === 'bool') return 0.85;
      if (f.type === 'ref') return 1.15;
      return f.primary ? 1.6 : 1.1;
    };
    const grid = cols.map((c) => `${weightOf(c.field)}fr`).join(' ');
    const head = cols.map((c) => `<span>${esc(c.field.label)}</span>`).join('');
    const body = rows.map((r) => {
      const cells = cols.map((c) => {
        const isPrimary = c.field.primary === true;
        const isNum = c.field.type === 'money' || c.field.type === 'number';
        return `<span class="${isNum ? 'ae-num' : ''} ${isPrimary ? 'ae-strong' : ''}">${esc(fmtValue(c.field, r.data[c.key], refs))}</span>`;
      }).join('');
      return `<div class="ae-row" data-row="${esc(r.id)}" role="button" tabindex="0">${cells}</div>`;
    }).join('');
    el.innerHTML = `<div class="ae-head" style="grid-template-columns:${grid}">${head}</div>
      <div class="ae-body" style="--grid:${grid}">${body}</div>`;
    el.querySelectorAll('.ae-row').forEach((node) => {
      node.addEventListener('click', () => onRowClick && onRowClick(node.getAttribute('data-row')));
    });
  }

  function renderDetail(el, schema, view, row, refs, relatedRows) {
    const entKey = view.entity;
    const cols = (view.fields || []).map((k) => ({ key: k, field: fieldOf(schema, entKey, k) })).filter((c) => c.field);
    const body = cols.map((c) => `
      <div class="ae-kv">
        <div class="ae-k">${esc(c.field.label)}</div>
        <div class="ae-v">${esc(fmtValue(c.field, row.data[c.key], refs))}</div>
      </div>`).join('');

    let related = '';
    for (const rel of view.related || []) {
      const relEnt = entityOf(schema, rel.entity);
      if (!relEnt) continue;
      const prim = primaryOf(schema, rel.entity);
      const items = (relatedRows && relatedRows[rel.entity]) || [];
      const rowsHtml = items.length
        ? items.map((r) => {
          const extra = relEnt.fields.find((f) => f.type === 'datetime') || relEnt.fields.find((f) => f.type === 'date');
          const when = extra ? fmtValue(extra, r.data[extra.key], refs) : '';
          return `<div class="ae-rel-row">
              <span class="ae-strong">${esc(fmtValue(prim, r.data[prim.key], refs))}</span>
              ${when ? `<span class="ae-dim">${esc(when)}</span>` : ''}
            </div>`;
        }).join('')
        : '<div class="ae-empty small">暂无</div>';
      related += `<div class="ae-rel"><div class="ae-rel-title">${esc(rel.label || relEnt.label)}</div>${rowsHtml}</div>`;
    }

    el.innerHTML = `<div class="ae-detail">${body}</div>${related}`;
  }

  /** 表单控件（新增/编辑共用）。refOptions = { 目标实体: [{id, name}] } */
  function formHtml(schema, entityKey, data, refOptions) {
    const ent = entityOf(schema, entityKey);
    if (!ent) return '';
    const val = data || {};
    return ent.fields.map((f) => {
      const v = val[f.key];
      const req = f.required ? ' required' : '';
      const label = `<label class="ae-label" for="f-${f.key}">${esc(f.label)}${f.required ? '<i>*</i>' : ''}</label>`;
      let input = '';
      if (f.type === 'select') {
        const opts = ['<option value="">请选择</option>']
          .concat(f.options.map((o) => `<option value="${esc(o)}"${String(v) === String(o) ? ' selected' : ''}>${esc(o)}</option>`));
        input = `<select class="ae-input" id="f-${f.key}" data-key="${f.key}"${req}>${opts.join('')}</select>`;
      } else if (f.type === 'bool') {
        input = `<input class="ae-check" type="checkbox" id="f-${f.key}" data-key="${f.key}"${v ? ' checked' : ''} />`;
      } else if (f.type === 'ref') {
        const list = (refOptions && refOptions[f.target]) || [];
        const opts = ['<option value="">请选择</option>']
          .concat(list.map((o) => `<option value="${esc(o.id)}"${String(v) === String(o.id) ? ' selected' : ''}>${esc(o.name)}</option>`));
        input = `<select class="ae-input" id="f-${f.key}" data-key="${f.key}"${req}>${opts.join('')}</select>`;
      } else if (f.type === 'number' || f.type === 'money') {
        input = `<input class="ae-input" type="number" step="${f.type === 'money' ? '0.01' : 'any'}" id="f-${f.key}" data-key="${f.key}" value="${v == null ? '' : esc(v)}"${req} />`;
      } else if (f.type === 'date') {
        input = `<input class="ae-input" type="date" id="f-${f.key}" data-key="${f.key}" value="${v == null ? '' : esc(String(v).slice(0, 10))}"${req} />`;
      } else if (f.type === 'datetime') {
        input = `<input class="ae-input" type="datetime-local" id="f-${f.key}" data-key="${f.key}" value="${v == null ? '' : esc(String(v).slice(0, 16).replace(' ', 'T'))}"${req} />`;
      } else if (f.type === 'tags') {
        input = `<input class="ae-input" type="text" id="f-${f.key}" data-key="${f.key}" value="${esc(Array.isArray(v) ? v.join('，') : v || '')}" placeholder="用逗号分隔"${req} />`;
      } else {
        input = `<input class="ae-input" type="text" id="f-${f.key}" data-key="${f.key}" value="${esc(v == null ? '' : v)}" maxlength="120"${req} />`;
      }
      return `<div class="ae-field">${label}${input}</div>`;
    }).join('');
  }

  /** 从表单收集值（按 schema 字段类型转）。 */
  function collectForm(formEl, schema, entityKey) {
    const ent = entityOf(schema, entityKey);
    const out = {};
    for (const f of ent.fields) {
      const node = formEl.querySelector(`[data-key="${f.key}"]`);
      if (!node) continue;
      if (f.type === 'bool') out[f.key] = node.checked ? 1 : 0;
      else if (f.type === 'tags') out[f.key] = node.value ? node.value.split(/[,，\s]+/).filter(Boolean) : [];
      else out[f.key] = node.value === '' ? null : node.value;
    }
    return out;
  }

  /** 一个实体在本页的默认入口视图。 */
  function entryView(schema, entityKey) {
    return listViewOf(schema, entityKey) || viewsOf(schema, entityKey)[0] || null;
  }

  root.JarvisApp = {
    esc, entityOf, fieldOf, primaryOf, viewsOf, listViewOf, detailViewOf,
    fmtValue, refEntities, renderList, renderDetail, formHtml, collectForm, entryView,
  };
})(window);
