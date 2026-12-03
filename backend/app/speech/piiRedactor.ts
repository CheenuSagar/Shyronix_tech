export interface RedactionResult {
  redactedText: string;
  hasPii: boolean;
  piiTypes: string[];
}

const PII_RULES: Array<{ type: string; regex: RegExp; replacement: string }> = [
  {
    type: 'AADHAAR',
    regex: /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g,
    replacement: '[AADHAAR_REDACTED]'
  },
  {
    type: 'PAN',
    regex: /\b[A-Z]{5}\d{4}[A-Z]\b/g,
    replacement: '[PAN_REDACTED]'
  },
  {
    type: 'CARD',
    regex: /\b(?:\d{4}[\s-]?){3}\d{4}\b/g,
    replacement: '[CARD_REDACTED]'
  },
  {
    type: 'PHONE_IN',
    regex: /(?:\+91[\s-]?)?\b[6-9]\d{9}\b/g,
    replacement: '[PHONE_REDACTED]'
  },
  {
    type: 'UPI',
    regex: /\b[a-zA-Z0-9._-]+@(?:oksbi|okaxis|okicici|okhdfcbank|ybl|paytm|upi|ibl|axl)\b/gi,
    replacement: '[UPI_REDACTED]'
  },
  {
    type: 'EMAIL',
    regex: /\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/g,
    replacement: '[EMAIL_REDACTED]'
  }
];

export function redactSensitiveInfo(text: string): RedactionResult {
  let output = text;
  const foundTypes = new Set<string>();

  for (const rule of PII_RULES) {
    rule.regex.lastIndex = 0;
    if (rule.regex.test(output)) {
      foundTypes.add(rule.type);
      rule.regex.lastIndex = 0;
      output = output.replace(rule.regex, rule.replacement);
    }
  }

  return {
    redactedText: output,
    hasPii: foundTypes.size > 0,
    piiTypes: Array.from(foundTypes)
  };
}
