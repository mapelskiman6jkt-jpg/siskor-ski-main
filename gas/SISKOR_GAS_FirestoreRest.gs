/**
 * SISKOR-SKI — Firestore REST adapter for Google Apps Script.
 *
 * GAS COPY/STAGING ONLY until separately reviewed and configured.
 *
 * This adapter uses the Apps Script execution identity (ScriptApp.getOAuthToken),
 * not a browser token and not a service-account private key. The script must run
 * as the trusted owner and that identity must have Firestore IAM permission.
 *
 * Required Script Properties:
 *   SISKOR_FIREBASE_PROJECT_ID = siskor-ski
 *   SISKOR_FIRESTORE_DATABASE_ID = exact Firestore database ID
 *
 * Required manifest scopes (merge into the existing appsscript.json; do not
 * replace other scopes):
 *   https://www.googleapis.com/auth/datastore
 *   https://www.googleapis.com/auth/script.external_request
 *
 * IMPORTANT:
 * - Firestore IAM/OAuth calls bypass Firestore Security Rules. Every caller must
 *   be authenticated and tenant-authorized in GAS before calling this adapter.
 * - This file does not create databases, collections, documents, or IAM grants.
 * - No function in this file is wired to the public dispatcher by default.
 */

var SKS_FIRESTORE_API_ROOT_ = 'https://firestore.googleapis.com/v1';
var SKS_FIRESTORE_EXPECTED_PROJECT_ = 'siskor-ski';

function sksFirestoreConfig_() {
  var props = PropertiesService.getScriptProperties();
  var projectId = String(
    props.getProperty('SISKOR_FIREBASE_PROJECT_ID') || SKS_FIRESTORE_EXPECTED_PROJECT_
  ).trim();
  var databaseId = String(
    props.getProperty('SISKOR_FIRESTORE_DATABASE_ID') || ''
  ).trim();

  if (projectId !== SKS_FIRESTORE_EXPECTED_PROJECT_) {
    throw new Error('FIRESTORE_PROJECT_MISMATCH: Project Firestore tidak sesuai target SISKOR.');
  }
  if (!databaseId || !/^[A-Za-z0-9_-]{3,128}$/.test(databaseId)) {
    throw new Error('FIRESTORE_NOT_CONFIGURED: ID database Firestore belum dikonfigurasi dengan benar.');
  }

  var token = '';
  try {
    token = String(ScriptApp.getOAuthToken() || '');
  } catch (_) {
    token = '';
  }
  if (!token) {
    throw new Error('FIRESTORE_OAUTH_UNAVAILABLE: Token OAuth eksekusi GAS tidak tersedia.');
  }

  return { projectId: projectId, databaseId: databaseId, accessToken: token };
}

function sksFirestorePathSegments_(path, expectedParity) {
  var raw = String(path || '').trim();
  var parts = raw.split('/');
  if (!raw || parts.some(function(part) {
    return !part || part === '.' || part === '..' || !/^[A-Za-z0-9_-]{1,150}$/.test(part);
  })) {
    throw new Error('FIRESTORE_PATH_INVALID: Jalur dokumen Firestore tidak valid.');
  }
  if (expectedParity && parts.length % 2 !== expectedParity) {
    throw new Error('FIRESTORE_PATH_INVALID: Jenis jalur koleksi/dokumen tidak sesuai.');
  }
  return parts;
}

function sksFirestoreDocumentUrl_(config, documentPath) {
  var parts = sksFirestorePathSegments_(documentPath, 0);
  if (parts.length % 2 !== 0) {
    throw new Error('FIRESTORE_PATH_INVALID: Jalur dokumen harus berakhir pada ID dokumen.');
  }
  return SKS_FIRESTORE_API_ROOT_ + '/projects/' +
    encodeURIComponent(config.projectId) + '/databases/' +
    encodeURIComponent(config.databaseId) + '/documents/' +
    parts.map(encodeURIComponent).join('/');
}

function sksFirestoreValueEncode_(value) {
  if (value === null) return { nullValue: null };
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') {
    if (!isFinite(value)) throw new Error('FIRESTORE_VALUE_INVALID: Angka harus finite.');
    return Number.isInteger(value)
      ? { integerValue: String(value) }
      : { doubleValue: value };
  }
  if (Array.isArray(value)) {
    return { arrayValue: { values: value.map(sksFirestoreValueEncode_) } };
  }
  if (typeof value === 'object') {
    var fields = {};
    Object.keys(value).forEach(function(key) {
      if (value[key] !== undefined) fields[key] = sksFirestoreValueEncode_(value[key]);
    });
    return { mapValue: { fields: fields } };
  }
  throw new Error('FIRESTORE_VALUE_INVALID: Tipe data tidak didukung Firestore.');
}

function sksFirestoreValueDecode_(value) {
  if (!value || typeof value !== 'object') return null;
  if (Object.prototype.hasOwnProperty.call(value, 'nullValue')) return null;
  if (Object.prototype.hasOwnProperty.call(value, 'stringValue')) return value.stringValue;
  if (Object.prototype.hasOwnProperty.call(value, 'booleanValue')) return value.booleanValue;
  if (Object.prototype.hasOwnProperty.call(value, 'integerValue')) return Number(value.integerValue);
  if (Object.prototype.hasOwnProperty.call(value, 'doubleValue')) return Number(value.doubleValue);
  if (Object.prototype.hasOwnProperty.call(value, 'timestampValue')) return value.timestampValue;
  if (Object.prototype.hasOwnProperty.call(value, 'referenceValue')) return value.referenceValue;
  if (Object.prototype.hasOwnProperty.call(value, 'bytesValue')) return value.bytesValue;
  if (Object.prototype.hasOwnProperty.call(value, 'geoPointValue')) return value.geoPointValue;
  if (value.arrayValue) {
    return (value.arrayValue.values || []).map(sksFirestoreValueDecode_);
  }
  if (value.mapValue) {
    var out = {};
    var mapFields = value.mapValue.fields || {};
    Object.keys(mapFields).forEach(function(key) {
      out[key] = sksFirestoreValueDecode_(mapFields[key]);
    });
    return out;
  }
  return null;
}

function sksFirestoreDecodeDocument_(document) {
  if (!document || typeof document !== 'object') return null;
  var fields = {};
  var rawFields = document.fields || {};
  Object.keys(rawFields).forEach(function(key) {
    fields[key] = sksFirestoreValueDecode_(rawFields[key]);
  });
  var name = String(document.name || '');
  var id = name ? name.substring(name.lastIndexOf('/') + 1) : '';
  return {
    id: id,
    name: name,
    fields: fields,
    createTime: document.createTime || null,
    updateTime: document.updateTime || null
  };
}

function sksFirestoreRequest_(method, url, payload, allowNotFound) {
  var config = sksFirestoreConfig_();
  var options = {
    method: String(method || 'get').toLowerCase(),
    headers: { Authorization: 'Bearer ' + config.accessToken },
    muteHttpExceptions: true
  };
  if (payload !== undefined) {
    options.contentType = 'application/json';
    options.payload = JSON.stringify(payload);
  }

  var response;
  try {
    response = UrlFetchApp.fetch(url, options);
  } catch (_) {
    throw new Error('FIRESTORE_TRANSPORT_FAILED: Tidak dapat menghubungi Firestore REST API.');
  }

  var status = response.getResponseCode();
  var bodyText = response.getContentText() || '';
  if (status === 404 && allowNotFound === true) return null;
  if (status < 200 || status >= 300) {
    var code = status === 401 || status === 403
      ? 'FIRESTORE_PERMISSION_DENIED'
      : status === 429 || status >= 500
        ? 'FIRESTORE_TEMPORARILY_UNAVAILABLE'
        : 'FIRESTORE_REQUEST_FAILED';
    throw new Error(code + ': Firestore menolak permintaan (HTTP ' + status + ').');
  }
  if (!bodyText) return {};
  try {
    return JSON.parse(bodyText);
  } catch (_) {
    throw new Error('FIRESTORE_RESPONSE_INVALID: Respons Firestore bukan JSON valid.');
  }
}

/** Read one document. Returns null when the document does not exist. */
function sksFirestoreGetDocument_(documentPath) {
  var config = sksFirestoreConfig_();
  var url = sksFirestoreDocumentUrl_(config, documentPath);
  var result = sksFirestoreRequest_('get', url, undefined, true);
  return result ? sksFirestoreDecodeDocument_(result) : null;
}

/** Create a new document; an existing document is never overwritten. */
function sksFirestoreCreateDocument_(collectionPath, documentId, data) {
  var config = sksFirestoreConfig_();
  var parts = sksFirestorePathSegments_(collectionPath, 1);
  var id = String(documentId || '').trim();
  if (!/^[A-Za-z0-9_-]{1,150}$/.test(id)) {
    throw new Error('FIRESTORE_DOCUMENT_ID_INVALID: ID dokumen tidak valid.');
  }
  var fields = {};
  Object.keys(data || {}).forEach(function(key) {
    if ((data || {})[key] !== undefined) fields[key] = sksFirestoreValueEncode_((data || {})[key]);
  });
  var url = SKS_FIRESTORE_API_ROOT_ + '/projects/' +
    encodeURIComponent(config.projectId) + '/databases/' +
    encodeURIComponent(config.databaseId) + '/documents/' +
    parts.map(encodeURIComponent).join('/') + '?documentId=' + encodeURIComponent(id);
  var result = sksFirestoreRequest_('post', url, { fields: fields }, false);
  return sksFirestoreDecodeDocument_(result);
}

/** Patch only the supplied fields; callers must enforce tenant/resource ownership first. */
function sksFirestorePatchDocument_(documentPath, data) {
  var config = sksFirestoreConfig_();
  var url = sksFirestoreDocumentUrl_(config, documentPath);
  var fields = {};
  var masks = [];
  Object.keys(data || {}).forEach(function(key) {
    if ((data || {})[key] !== undefined) {
      fields[key] = sksFirestoreValueEncode_((data || {})[key]);
      masks.push('updateMask.fieldPaths=' + encodeURIComponent(key));
    }
  });
  if (!masks.length) throw new Error('FIRESTORE_PATCH_EMPTY: Tidak ada field untuk diperbarui.');
  var result = sksFirestoreRequest_('patch', url + '?' + masks.join('&'), { fields: fields }, false);
  return sksFirestoreDecodeDocument_(result);
}

/** Delete one document. This is intentionally not exposed through secure_v2. */
function sksFirestoreDeleteDocument_(documentPath) {
  var config = sksFirestoreConfig_();
  var url = sksFirestoreDocumentUrl_(config, documentPath);
  sksFirestoreRequest_('delete', url, undefined, true);
  return true;
}

/**
 * Query one collection with equality filters only. Collection path may be top-level
 * (e.g. schoolMemberships) or nested (e.g. schools/abc/classes).
 */
function sksFirestoreQueryCollection_(collectionPath, filters, limit) {
  var config = sksFirestoreConfig_();
  var parts = sksFirestorePathSegments_(collectionPath, 1);
  var collectionId = parts[parts.length - 1];
  var parentParts = parts.slice(0, -1);
  var parent = SKS_FIRESTORE_API_ROOT_ + '/projects/' +
    encodeURIComponent(config.projectId) + '/databases/' +
    encodeURIComponent(config.databaseId) + '/documents' +
    (parentParts.length ? '/' + parentParts.map(encodeURIComponent).join('/') : '') +
    ':runQuery';

  var where = null;
  var safeFilters = Array.isArray(filters) ? filters : [];
  if (safeFilters.length) {
    var fieldFilters = safeFilters.map(function(filter) {
      var field = String(filter && filter.field || '').trim();
      var op = String(filter && filter.op || 'EQUAL').trim().toUpperCase();
      if (!/^[A-Za-z][A-Za-z0-9_]{0,99}$/.test(field) ||
          ['EQUAL', 'LESS_THAN', 'LESS_THAN_OR_EQUAL', 'GREATER_THAN', 'GREATER_THAN_OR_EQUAL'].indexOf(op) < 0) {
        throw new Error('FIRESTORE_QUERY_INVALID: Filter Firestore tidak valid.');
      }
      return {
        fieldFilter: {
          field: { fieldPath: field },
          op: op,
          value: sksFirestoreValueEncode_(filter.value)
        }
      };
    });
    where = fieldFilters.length === 1 ? fieldFilters[0] : {
      compositeFilter: { op: 'AND', filters: fieldFilters }
    };
  }

  var structuredQuery = {
    from: [{ collectionId: collectionId }],
    ...(where ? { where: where } : {}),
    limit: Math.min(1000, Math.max(1, Math.floor(Number(limit) || 100)))
  };
  var result = sksFirestoreRequest_('post', parent, { structuredQuery: structuredQuery }, false);
  return (Array.isArray(result) ? result : []).filter(function(row) {
    return row && row.document;
  }).map(function(row) {
    return sksFirestoreDecodeDocument_(row.document);
  });
}

/** Read-only connectivity probe for a known document path; no document is created. */
function sksFirestoreConnectionCheck_(documentPath) {
  var doc = sksFirestoreGetDocument_(documentPath);
  return {
    ok: true,
    projectId: SKS_FIRESTORE_EXPECTED_PROJECT_,
    databaseConfigured: true,
    documentFound: !!doc,
    documentId: doc ? doc.id : null
  };
}
