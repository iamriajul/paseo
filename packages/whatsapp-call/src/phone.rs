use std::fmt;

/// A phone number in international form, held as its digits. `Debug` hides them, so a number cannot
/// reach a log through a formatted struct.
#[derive(Clone, PartialEq, Eq)]
pub struct PhoneNumber(String);

impl PhoneNumber {
    /// Accepts `+` and 7 to 15 digits, with spaces, dashes, dots or parentheses between them.
    pub fn parse(text: &str) -> Option<Self> {
        let digits: String = text
            .trim()
            .strip_prefix('+')?
            .chars()
            .filter(|c| !matches!(c, ' ' | '-' | '.' | '(' | ')'))
            .collect();
        let valid = (7..=15).contains(&digits.len())
            && digits.bytes().all(|b| b.is_ascii_digit())
            && !digits.starts_with('0');
        valid.then_some(Self(digits))
    }

    pub fn digits(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for PhoneNumber {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("PhoneNumber(hidden)")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_international_numbers_however_they_are_spaced() {
        let plain = PhoneNumber::parse("+15550100123").unwrap();
        assert_eq!(plain.digits(), "15550100123");
        assert_eq!(PhoneNumber::parse(" +1 (555) 010-0123 "), Some(plain));
    }

    #[test]
    fn refuses_anything_else() {
        for text in [
            "",
            "+",
            "15550100123",
            "+0155501001",
            "+155501",
            "+1555010012345678",
            "+1555010012a",
            "+1555010@lid",
        ] {
            assert_eq!(PhoneNumber::parse(text), None, "{text:?}");
        }
    }

    #[test]
    fn debug_hides_the_number() {
        let text = format!("{:?}", PhoneNumber::parse("+15550100123"));
        assert!(!text.contains("555"), "{text}");
    }
}
