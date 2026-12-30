//! One exported function, [`seal`]: a request's body as the signed compact stream. The key stays with the host, which signs
//! when it is asked to. An instance seals one body and is then thrown away, so nothing here is freed.

use adam_cose_stream::{Alg, Context, Kind, ShortParams, encode_short_message, encode_short_stream};

/// The longest body that is signed whole. A longer one goes in signed pieces.
const WHOLE: usize = 4096;
/// The length of a piece.
const PIECE: usize = 16 * 1024;
const SIGNATURE: usize = 64;

#[link(wasm_import_module = "host")]
unsafe extern "C" {
    /// Signs `len` bytes at `message` and writes the 64 bytes of the signature to `out`.
    fn sign(message: *const u8, len: usize, out: *mut u8);
}

fn signed(message: &[u8]) -> Vec<u8> {
    let mut out = vec![0; SIGNATURE];
    // SAFETY: the host reads `message` and writes SIGNATURE bytes to `out`, both alive for the whole call.
    unsafe { sign(message.as_ptr(), message.len(), out.as_mut_ptr()) };
    out
}

/// Room for `len` bytes of input.
#[unsafe(no_mangle)]
pub extern "C" fn room(len: usize) -> *mut u8 {
    Vec::leak(vec![0; len]).as_mut_ptr()
}

/// Seals a body. The input is `p256 (1 byte) | kid (8) | nonce (8) | expiry (8, big endian)`, then the audience, the path, the
/// type and the body, each after its length (4 bytes, big endian). Answers `address << 32 | length`, or 0 for a bad input.
///
/// # Safety
/// `input` came from [`room`] with this `len`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn seal(input: *const u8, len: usize) -> u64 {
    // SAFETY: the caller's promise.
    let input = unsafe { std::slice::from_raw_parts(input, len) };
    let Some(body) = sealed(input) else { return 0 };
    let body: &[u8] = Vec::leak(body);
    (body.as_ptr() as u64) << 32 | body.len() as u64
}

fn sealed(mut input: &[u8]) -> Option<Vec<u8>> {
    let [p256] = fixed(&mut input)?;
    let kid = fixed(&mut input)?;
    let nonce = fixed(&mut input)?;
    let exp = i64::from_be_bytes(fixed(&mut input)?);
    let audience = text(&mut input)?;
    let path = text(&mut input)?;
    let content_type = text(&mut input)?;
    let body = field(&mut input)?;
    let params = ShortParams {
        alg: if p256 == 1 { Alg::Esp256 } else { Alg::Ed25519 },
        context: Context {
            audience,
            method: "POST",
            path,
            query: None,
            contract: None,
        },
        content_type,
        exp,
    };
    Some(if body.len() <= WHOLE {
        encode_short_message(&signed, kid, nonce, &params, body).body
    } else {
        encode_short_stream(&signed, kid, nonce, &params, PIECE, Kind::Bytes, body).body
    })
}

fn fixed<const N: usize>(input: &mut &[u8]) -> Option<[u8; N]> {
    let (head, rest) = input.split_first_chunk::<N>()?;
    *input = rest;
    Some(*head)
}

fn field<'a>(input: &mut &'a [u8]) -> Option<&'a [u8]> {
    let len = u32::from_be_bytes(fixed(input)?) as usize;
    let (head, rest) = input.split_at_checked(len)?;
    *input = rest;
    Some(head)
}

fn text<'a>(input: &mut &'a [u8]) -> Option<&'a str> {
    std::str::from_utf8(field(input)?).ok()
}
