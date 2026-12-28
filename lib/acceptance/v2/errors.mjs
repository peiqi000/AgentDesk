/** v2 验收内核的错误类型。所有错误只描述事实，不替调用方决定验收裁决。 */

export class AcceptanceV2Error extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = options.name || 'AcceptanceV2Error';
    this.code = options.code || 'ACCEPTANCE_V2_ERROR';
    this.field = options.field ?? null;
    this.details = options.details ?? null;
    if (options.cause !== undefined) this.cause = options.cause;
  }
}

export class V2ValidationError extends AcceptanceV2Error {
  constructor(message, field = null) {
    super(message, { name: 'V2ValidationError', code: 'V2_VALIDATION_FAILED', field });
  }
}

export class V2SecurityError extends AcceptanceV2Error {
  constructor(message, code = 'V2_SECURITY_VIOLATION', details = null) {
    super(message, { name: 'V2SecurityError', code, details });
  }
}

export class ResultVerificationError extends AcceptanceV2Error {
  constructor(message, details = null) {
    super(message, { name: 'ResultVerificationError', code: 'RESULT_VERIFICATION_FAILED', details });
  }
}

export function isV2Error(error) {
  return error instanceof AcceptanceV2Error;
}
