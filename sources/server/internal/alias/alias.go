package alias

import (
	"errors"
	"strings"
)

const (
	MaxAliasLength    = 64
	MaxHostnameLength = 255

	asciiSpace = " \t\n\v\f\r"
)

var ErrInvalidAlias = errors.New("invalid alias")

func isPrintableASCIIByte(b byte) bool {
	return b >= 0x20 && b <= 0x7e
}

// Normalize trims surrounding ASCII whitespace and validates a user- or
// agent-supplied alias (authoritative rules; mirrored in agent utils::NormalizeAlias
// for local CLI/config diagnostics). An empty result (with nil error) represents
// an unset/cleared alias.
func Normalize(raw string) (string, error) {
	s := strings.Trim(raw, asciiSpace)
	if s == "" {
		return "", nil
	}
	if len(s) > MaxAliasLength {
		return "", ErrInvalidAlias
	}
	for i := 0; i < len(s); i++ {
		if !isPrintableASCIIByte(s[i]) {
			return "", ErrInvalidAlias
		}
	}
	return s, nil
}

// SanitizeHostname trims whitespace, keeps printable ASCII only, and caps
// length so an unexpected OS hostname never breaks agent registration.
func SanitizeHostname(raw string) string {
	s := strings.Trim(raw, asciiSpace)
	var b strings.Builder
	for i := 0; i < len(s) && b.Len() < MaxHostnameLength; i++ {
		if isPrintableASCIIByte(s[i]) {
			b.WriteByte(s[i])
		}
	}
	return strings.Trim(b.String(), asciiSpace)
}
