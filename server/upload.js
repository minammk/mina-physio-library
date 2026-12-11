'use strict';
const path = require('path');
const multer = require('multer');
const { UPLOAD_DIR } = require('./db');
const { randomToken } = require('./security');

const ALLOWED = {
  'application/pdf': 'pdf',
  'image/jpeg': 'image', 'image/png': 'image', 'image/webp': 'image', 'image/gif': 'image',
  'video/mp4': 'video', 'video/webm': 'video', 'video/quicktime': 'video',
  'audio/mpeg': 'audio', 'audio/mp4': 'audio', 'audio/aac': 'audio', 'audio/ogg': 'audio',
  'audio/wav': 'audio', 'audio/x-wav': 'audio', 'audio/webm': 'audio', 'audio/m4a': 'audio',
};

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  // never trust the client filename: store under a random name with a safe extension
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 6) || '';
    cb(null, `${Date.now()}-${randomToken(10)}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 80 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    const kind = ALLOWED[file.mimetype];
    if (!kind) return cb(new Error('unsupported_type'));
    file.kind = kind;
    cb(null, true);
  },
});

module.exports = { upload, ALLOWED };
