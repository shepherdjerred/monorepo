//! The name constraints of the CA certificate, which decide the hosts it may decrypt.

use crate::types::GatewayError;
use rcgen::{GeneralSubtree, NameConstraints};
use rustls::pki_types::CertificateDer;
use x509_parser::der_parser::der::parse_der;
use x509_parser::extensions::{self, GeneralName, ParsedExtension};
use x509_parser::oid_registry::OID_X509_EXT_NAME_CONSTRAINTS;

/// Read the DNS name constraints of `ca_cert`, or `None` if it has no constraints.
///
/// Constraints that are present but cannot be read in full are an error. Treating them
/// as absent would let the gateway decrypt hosts that the CA excludes.
pub(super) fn read(ca_cert: &CertificateDer<'_>) -> Result<Option<NameConstraints>, GatewayError> {
    let unreadable = || GatewayError::Tls("CA cert name constraints cannot be read".to_owned());
    let (_, cert) = x509_parser::parse_x509_certificate(ca_cert).map_err(|_| unreadable())?;
    let Some(extension) = cert
        .get_extension_unique(&OID_X509_EXT_NAME_CONSTRAINTS)
        .map_err(|_| unreadable())?
    else {
        return Ok(None);
    };
    let ParsedExtension::NameConstraints(constraints) = extension.parsed_extension() else {
        return Err(unreadable());
    };

    // x509-parser drops a list that it cannot read, and whatever follows it, without an
    // error. Every element of the extension must have become one of the two non-empty lists
    // (RFC 5280 GeneralSubtrees ::= SEQUENCE SIZE (1..MAX) OF GeneralSubtree).
    let (rest, sequence) = parse_der(extension.value).map_err(|_| unreadable())?;
    let elements = sequence.as_sequence().map_err(|_| unreadable())?.len();
    let non_empty = |list: &Option<Vec<extensions::GeneralSubtree<'_>>>| {
        list.as_ref().is_some_and(|subtrees| !subtrees.is_empty())
    };
    let lists = usize::from(non_empty(&constraints.permitted_subtrees))
        + usize::from(non_empty(&constraints.excluded_subtrees));
    if !rest.is_empty() || lists == 0 || elements != lists {
        return Err(unreadable());
    }

    let dns_names = |subtrees: &Option<Vec<extensions::GeneralSubtree<'_>>>| {
        let mut names = Vec::new();
        for subtree in subtrees.iter().flatten() {
            match &subtree.base {
                GeneralName::DNSName(name) => {
                    names.push(GeneralSubtree::DnsName((*name).to_owned()));
                }
                // A name that x509-parser could not decode, such as a DNS name that is
                // not text.
                GeneralName::Invalid(..) => return Err(unreadable()),
                // Constraints on other kinds of name say nothing about DNS names.
                _ => {}
            }
        }
        Ok(names)
    };
    Ok(Some(NameConstraints {
        permitted_subtrees: dns_names(&constraints.permitted_subtrees)?,
        excluded_subtrees: dns_names(&constraints.excluded_subtrees)?,
    }))
}

#[cfg(test)]
mod tests {
    use crate::tls::CertAuthority;
    use rcgen::{BasicConstraints, CertificateParams, CustomExtension, IsCa, KeyPair};

    /// Load a CA whose name constraints extension has exactly these bytes.
    fn load(extension: &[u8]) -> Result<CertAuthority, Box<dyn std::error::Error>> {
        let key = KeyPair::generate()?;
        let mut params = CertificateParams::default();
        params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
        params.custom_extensions = vec![CustomExtension::from_oid_content(
            &[2, 5, 29, 30],
            extension.to_vec(),
        )];
        let cert = params.self_signed(&key)?;
        Ok(CertAuthority::from_pem_strs(
            &cert.pem(),
            &key.serialize_pem(),
        )?)
    }

    /// `permittedSubtrees` naming `a.test`.
    const PERMIT_A_TEST: &[u8] = b"\xa0\x0a\x30\x08\x82\x06a.test";

    fn sequence(parts: &[&[u8]]) -> Result<Vec<u8>, std::num::TryFromIntError> {
        let content = parts.concat();
        let mut der = vec![0x30, u8::try_from(content.len())?];
        der.extend(content);
        Ok(der)
    }

    #[test]
    fn readable_constraints_limit_the_hosts() -> Result<(), Box<dyn std::error::Error>> {
        let ca = load(&sequence(&[PERMIT_A_TEST])?)?;
        assert!(ca.permits("a.test"));
        assert!(!ca.permits("b.test"));
        Ok(())
    }

    #[test]
    fn a_ca_with_unreadable_constraints_is_refused() -> Result<(), Box<dyn std::error::Error>> {
        // A list holding a kind of name that does not exist.
        let unknown_permitted: &[u8] = b"\xa0\x05\x30\x03\x89\x01\x00";
        let unknown_excluded: &[u8] = b"\xa1\x05\x30\x03\x89\x01\x00";
        let exclude_a_test: &[u8] = b"\xa1\x0a\x30\x08\x82\x06a.test";
        // A DNS name that is not text.
        let binary_name: &[u8] = b"\xa1\x05\x30\x03\x82\x01\xff";

        for (case, extension) in [
            ("not a sequence", vec![0x05, 0x00]),
            ("empty", sequence(&[])?),
            ("empty permitted", sequence(&[b"\xa0\x00"])?),
            ("empty excluded", sequence(&[b"\xa1\x00"])?),
            ("unreadable permitted", sequence(&[unknown_permitted])?),
            (
                "unreadable excluded",
                sequence(&[PERMIT_A_TEST, unknown_excluded])?,
            ),
            ("wrong order", sequence(&[exclude_a_test, PERMIT_A_TEST])?),
            ("trailing element", sequence(&[PERMIT_A_TEST, b"\x05\x00"])?),
            ("binary DNS name", sequence(&[binary_name])?),
        ] {
            assert!(load(&extension).is_err(), "{case} must be refused");
        }
        Ok(())
    }
}
