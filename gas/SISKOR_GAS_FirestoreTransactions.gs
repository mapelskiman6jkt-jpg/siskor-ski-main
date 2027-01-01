/**
 * SISKOR-SKI — Firestore REST transaction primitives.
 *
 * GAS COPY/STAGING ONLY. Requires SISKOR_GAS_FirestoreRest.gs.
 * These primitives are deliberately not wired to secure_v2 yet.
 *
 * Firestore transaction lifecycle:
 *   tx = sksFirestoreBeginTransaction_()
 *   doc = sksFirestoreGetDocumentInTransaction_(tx, 'schools/...')
 *   sksFirestoreCommitTransaction_(tx, writes)
 *
 * Supported write descriptors:
 *   {type:'create', path:'collection/id', data:{...}}
 *   {type:'patch', path:'collection/id', data:{...}}
 *   {type:'delete', path:'collection/id'}
 *
 * A transaction is single-use. Never retry a commit with a new transaction
 * unless the caller first re-reads and re-evaluates its business invariants.
 */
function sksFirestoreTransactionBaseUrl_() {
  var config = sksFirestoreConfig_();
  return SKS_FIRESTORE_API_ROOT_ + '/projects/' +
    encodeURIComponent(config.projectId) + '/databases/' +
    encodeURIComponent(config.databaseId) + '/documents';
}

function sksFirestoreBeginTransaction_() {
  var url = sksFirestoreTransactionBaseUrl_() + ':beginTransaction';
  var result = sksFirestoreRequest_('post', url, { options: { readWrite: {} } }, false);
  var token = String(result && result.transaction || '');
  if (!token) throw new Error('FIRESTORE_TRANSACTION_INVALID: Firestore tidak mengembalikan token transaksi.');
  return { token: token, state: 'ACTIVE' };
}

function sksFirestoreGetDocumentInTransaction_(transaction, documentPath) {
  if (!transaction || transaction.state !== 'ACTIVE' || !transaction.token) {
    throw new Error('FIRESTORE_TRANSACTION_STATE: Transaksi tidak aktif.');
  }
  var config = sksFirestoreConfig_();
  var url = sksFirestoreDocumentUrl_(config, documentPath) +
    '?transaction=' + encodeURIComponent(transaction.token);
  var result = sksFirestoreRequest_('get', url, undefined, true);
  return result ? sksFirestoreDecodeDocument_(result) : null;
}

/**
 * Run a collection query inside the same transaction snapshot.
 * Filters are equality-only, matching the non-transactional adapter contract.
 * The caller must still validate every returned document's tenant ownership.
 */
function sksFirestoreQueryCollectionInTransaction_(transaction, collectionPath, filters, limit) {
  if (!transaction || transaction.state !== 'ACTIVE' || !transaction.token) {
    throw new Error('FIRESTORE_TRANSACTION_STATE: Transaksi tidak aktif.');
  }

  var config = sksFirestoreConfig_();
  var parts = sksFirestorePathSegments_(collectionPath, 1);
  var collectionId = parts[parts.length - 1];
  var parentParts = parts.slice(0, -1);
  var url = SKS_FIRESTORE_API_ROOT_ + '/projects/' +
    encodeURIComponent(config.projectId) + '/databases/' +
    encodeURIComponent(config.databaseId) + '/documents' +
    (parentParts.length ? '/' + parentParts.map(encodeURIComponent).join('/') : '') +
    ':runQuery';

  var safeFilters = Array.isArray(filters) ? filters : [];
  var fieldFilters = safeFilters.map(function(filter) {
    var field = String(filter && filter.field || '').trim();
    var op = String(filter && filter.op || 'EQUAL').trim().toUpperCase();
    if (!/^[A-Za-z][A-Za-z0-9_]{0,99}$/.test(field) || op !== 'EQUAL') {
      throw new Error('FIRESTORE_QUERY_INVALID: Filter transaksi hanya mendukung equality.');
    }
    return {
      fieldFilter: {
        field: { fieldPath: field },
        op: 'EQUAL',
        value: sksFirestoreValueEncode_(filter.value)
      }
    };
  });

  var where = null;
  if (fieldFilters.length === 1) where = fieldFilters[0];
  if (fieldFilters.length > 1) {
    where = { compositeFilter: { op: 'AND', filters: fieldFilters } };
  }

  var structuredQuery = {
    from: [{ collectionId: collectionId }],
    limit: Math.min(1000, Math.max(1, Math.floor(Number(limit) || 100)))
  };
  if (where) structuredQuery.where = where;

  var result = sksFirestoreRequest_('post', url, {
    structuredQuery: structuredQuery,
    transaction: transaction.token
  }, false);

  return (Array.isArray(result) ? result : []).filter(function(row) {
    return row && row.document;
  }).map(function(row) {
    return sksFirestoreDecodeDocument_(row.document);
  });
}

function sksFirestoreBuildTransactionWrite_(descriptor) {
  var item = descriptor && typeof descriptor === 'object' ? descriptor : {};
  var path = String(item.path || '');
  var config = sksFirestoreConfig_();
  var name = sksFirestoreDocumentUrl_(config, path);
  var type = String(item.type || '').toLowerCase();

  if (type === 'delete') {
    return { delete: name, currentDocument: { exists: true } };
  }
  if (type !== 'create' && type !== 'patch') {
    throw new Error('FIRESTORE_TRANSACTION_WRITE_INVALID: Jenis write tidak dikenal.');
  }

  var data = item.data && typeof item.data === 'object' && !Array.isArray(item.data)
    ? item.data : null;
  if (!data || !Object.keys(data).length) {
    throw new Error('FIRESTORE_TRANSACTION_WRITE_INVALID: Data write kosong atau tidak valid.');
  }
  var fields = {};
  var fieldPaths = [];
  Object.keys(data).forEach(function(key) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,99}$/.test(key) || data[key] === undefined) {
      throw new Error('FIRESTORE_TRANSACTION_WRITE_INVALID: Nama field tidak valid.');
    }
    fields[key] = sksFirestoreValueEncode_(data[key]);
    fieldPaths.push(key);
  });

  var write = {
    update: { name: name, fields: fields },
    currentDocument: type === 'create' ? { exists: false } : { exists: true }
  };
  if (type === 'patch') write.updateMask = { fieldPaths: fieldPaths };
  return write;
}

function sksFirestoreCommitTransaction_(transaction, descriptors) {
  if (!transaction || transaction.state !== 'ACTIVE' || !transaction.token) {
    throw new Error('FIRESTORE_TRANSACTION_STATE: Transaksi tidak aktif.');
  }
  var writes = Array.isArray(descriptors) ? descriptors : [];
  if (!writes.length || writes.length > 500) {
    throw new Error('FIRESTORE_TRANSACTION_WRITE_INVALID: Jumlah write harus 1 sampai 500.');
  }
  var encoded = writes.map(sksFirestoreBuildTransactionWrite_);
  var url = sksFirestoreTransactionBaseUrl_() + ':commit';
  try {
    var result = sksFirestoreRequest_('post', url, {
      transaction: transaction.token,
      writes: encoded
    }, false);
    transaction.state = 'COMMITTED';
    return result;
  } catch (err) {
    transaction.state = 'FAILED';
    throw err;
  }
}

function sksFirestoreRollbackTransaction_(transaction) {
  if (!transaction || transaction.state !== 'ACTIVE' || !transaction.token) return false;
  var url = sksFirestoreTransactionBaseUrl_() + ':rollback';
  try {
    sksFirestoreRequest_('post', url, { transaction: transaction.token }, false);
    transaction.state = 'ROLLED_BACK';
    return true;
  } catch (err) {
    transaction.state = 'ROLLBACK_FAILED';
    throw err;
  }
}
