//! iOS only: the keys this iPhone says yes to a Mac with (`approvals.rs`).
//!
//! Each is made in the Secure Enclave and never leaves it. iOS asks for Face
//! ID, or the passcode, each time one signs.

use objc2::{
    class, msg_send,
    rc::{autoreleasepool, Retained},
    runtime::AnyObject,
};

/// A Core Foundation object; each is an Objective-C object too.
type Ref = *const AnyObject;

#[link(name = "Security", kind = "framework")]
#[allow(non_upper_case_globals)]
unsafe extern "C" {
    static kSecAttrAccessControl: Ref;
    static kSecAttrAccessibleWhenUnlockedThisDeviceOnly: Ref;
    static kSecAttrApplicationTag: Ref;
    static kSecAttrIsPermanent: Ref;
    static kSecAttrKeySizeInBits: Ref;
    static kSecAttrKeyType: Ref;
    static kSecAttrKeyTypeECSECPrimeRandom: Ref;
    static kSecAttrTokenID: Ref;
    static kSecAttrTokenIDSecureEnclave: Ref;
    static kSecClass: Ref;
    static kSecClassKey: Ref;
    static kSecKeyAlgorithmECDSASignatureMessageX962SHA256: Ref;
    static kSecPrivateKeyAttrs: Ref;
    static kSecReturnRef: Ref;
    static kSecUseAuthenticationContext: Ref;

    fn SecAccessControlCreateWithFlags(
        allocator: Ref,
        protection: Ref,
        flags: usize,
        error: *mut *mut AnyObject,
    ) -> *mut AnyObject;
    fn SecItemCopyMatching(query: Ref, result: *mut *mut AnyObject) -> i32;
    fn SecItemDelete(query: Ref) -> i32;
    fn SecKeyCopyExternalRepresentation(key: Ref, error: *mut *mut AnyObject) -> *mut AnyObject;
    fn SecKeyCopyPublicKey(key: Ref) -> *mut AnyObject;
    fn SecKeyCreateRandomKey(attributes: Ref, error: *mut *mut AnyObject) -> *mut AnyObject;
    fn SecKeyCreateSignature(
        key: Ref,
        algorithm: Ref,
        data: Ref,
        error: *mut *mut AnyObject,
    ) -> *mut AnyObject;
}

#[link(name = "LocalAuthentication", kind = "framework")]
unsafe extern "C" {}

/// `kSecAccessControlUserPresence` (Face ID, else the passcode) and
/// `kSecAccessControlPrivateKeyUsage`.
const FACE_ID_TO_SIGN: usize = 1 | 1 << 30;

/// What a Copy or Create function returned, or what it says went wrong.
///
/// # Safety
/// `made` and `error` come from one such call, so the caller owns both.
unsafe fn owned(
    made: *mut AnyObject,
    error: *mut AnyObject,
) -> Result<Retained<AnyObject>, String> {
    // SAFETY: as above; a CFError is an NSError.
    unsafe {
        let error = Retained::from_raw(error);
        Retained::from_raw(made).ok_or_else(|| {
            let code: isize = error.map_or(0, |error| msg_send![&*error, code]);
            format!("Security framework error {code}")
        })
    }
}

fn data(bytes: &[u8]) -> Retained<AnyObject> {
    // SAFETY: NSData copies `bytes`.
    unsafe {
        msg_send![class!(NSData), dataWithBytes: bytes.as_ptr().cast::<std::ffi::c_void>(), length: bytes.len()]
    }
}

fn bytes(data: &AnyObject) -> Vec<u8> {
    // SAFETY: `data` is an NSData, which keeps its bytes while it lives.
    unsafe {
        let length: usize = msg_send![data, length];
        let start: *const std::ffi::c_void = msg_send![data, bytes];
        if start.is_null() {
            return Vec::new();
        }
        std::slice::from_raw_parts(start.cast::<u8>(), length).to_vec()
    }
}

fn text(text: &str) -> Retained<AnyObject> {
    let text = std::ffi::CString::new(text.replace('\0', "")).unwrap_or_default();
    // SAFETY: a NUL-terminated UTF-8 string, which NSString copies.
    unsafe { msg_send![class!(NSString), stringWithUTF8String: text.as_ptr()] }
}

fn dictionary(entries: &[(Ref, Ref)]) -> Retained<AnyObject> {
    // SAFETY: every key is a CFString and every value a live object, which
    // the dictionary retains.
    unsafe {
        let made: Retained<AnyObject> = msg_send![class!(NSMutableDictionary), new];
        for (key, value) in entries {
            let _: () = msg_send![&*made, setObject: *value, forKey: *key];
        }
        made
    }
}

fn yes() -> Retained<AnyObject> {
    // SAFETY: a plain NSNumber.
    unsafe { msg_send![class!(NSNumber), numberWithBool: true] }
}

/// A random name for a new key.
pub fn name() -> String {
    // SAFETY: plain accessors; the text is copied before the pool drains.
    autoreleasepool(|_| unsafe {
        let made: Retained<AnyObject> = msg_send![class!(NSUUID), UUID];
        let text: Retained<AnyObject> = msg_send![&*made, UUIDString];
        let text: *const std::ffi::c_char = msg_send![&*text, UTF8String];
        std::ffi::CStr::from_ptr(text)
            .to_string_lossy()
            .into_owned()
    })
}

/// Makes the key `name`, and answers its public half (0x04, x, y).
pub fn make(name: &str) -> Result<Vec<u8>, String> {
    // SAFETY: Security framework calls as documented; `owned` takes what each
    // returns, and every object outlives the call that reads it.
    autoreleasepool(|_| unsafe {
        let mut error = std::ptr::null_mut();
        let control = SecAccessControlCreateWithFlags(
            std::ptr::null(),
            kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            FACE_ID_TO_SIGN,
            &mut error,
        );
        let control = owned(control, error)?;
        let (tag, yes) = (data(name.as_bytes()), yes());
        let bits: Retained<AnyObject> = msg_send![class!(NSNumber), numberWithInt: 256i32];
        let private = dictionary(&[
            (kSecAttrIsPermanent, &*yes),
            (kSecAttrApplicationTag, &*tag),
            (kSecAttrAccessControl, &*control),
        ]);
        let attributes = dictionary(&[
            (kSecAttrKeyType, kSecAttrKeyTypeECSECPrimeRandom),
            (kSecAttrKeySizeInBits, &*bits),
            (kSecAttrTokenID, kSecAttrTokenIDSecureEnclave),
            (kSecPrivateKeyAttrs, &*private),
        ]);
        let mut error = std::ptr::null_mut();
        let key = SecKeyCreateRandomKey(&*attributes, &mut error);
        let key = owned(key, error)?;
        let public = owned(SecKeyCopyPublicKey(&*key), std::ptr::null_mut())?;
        let mut error = std::ptr::null_mut();
        let public = SecKeyCopyExternalRepresentation(&*public, &mut error);
        Ok(bytes(&*owned(public, error)?))
    })
}

/// Signs `statement` with the key `name`, once the person confirms `reason`
/// with Face ID. Blocks until they do.
pub fn sign(name: &str, statement: &str, reason: &str) -> Result<Vec<u8>, String> {
    // SAFETY: as in `make`.
    autoreleasepool(|_| unsafe {
        let context: Retained<AnyObject> = msg_send![class!(LAContext), new];
        let _: () = msg_send![&*context, setLocalizedReason: &*text(reason)];
        let (tag, yes) = (data(name.as_bytes()), yes());
        let query = dictionary(&[
            (kSecClass, kSecClassKey),
            (kSecAttrApplicationTag, &*tag),
            (kSecReturnRef, &*yes),
            (kSecUseAuthenticationContext, &*context),
        ]);
        let mut key = std::ptr::null_mut();
        let status = SecItemCopyMatching(&*query, &mut key);
        let key = Retained::from_raw(key).ok_or(format!("no key ({status})"))?;
        let mut error = std::ptr::null_mut();
        let signature = SecKeyCreateSignature(
            &*key,
            kSecKeyAlgorithmECDSASignatureMessageX962SHA256,
            &*data(statement.as_bytes()),
            &mut error,
        );
        Ok(bytes(&*owned(signature, error)?))
    })
}

pub fn delete(name: &str) {
    // SAFETY: as in `make`.
    autoreleasepool(|_| unsafe {
        let tag = data(name.as_bytes());
        SecItemDelete(&*dictionary(&[
            (kSecClass, kSecClassKey),
            (kSecAttrApplicationTag, &*tag),
        ]));
    });
}

/// The app's own text for `key`, in the language iOS shows the app in.
pub fn localized(key: &str) -> String {
    // SAFETY: plain accessors; the text is copied before the pool drains.
    autoreleasepool(|_| unsafe {
        let bundle: Retained<AnyObject> = msg_send![class!(NSBundle), mainBundle];
        let none: Ref = std::ptr::null();
        let found: Retained<AnyObject> =
            msg_send![&*bundle, localizedStringForKey: &*text(key), value: none, table: none];
        let found: *const std::ffi::c_char = msg_send![&*found, UTF8String];
        std::ffi::CStr::from_ptr(found)
            .to_string_lossy()
            .into_owned()
    })
}
