'use strict';

class RelayLogsError extends Error {
  constructor(category, message, statusCode = 500) {
    super(message);
    this.name = 'RelayLogsError';
    this.category = category;
    this.statusCode = statusCode;
  }
}

module.exports = { RelayLogsError };
