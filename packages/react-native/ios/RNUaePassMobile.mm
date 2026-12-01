#import "RNUaePassMobile.h"
#import <Security/Security.h>
#import <WebKit/WebKit.h>

static const NSUInteger maximumPdfBytes = 32 * 1024 * 1024;
static const char pdfHeader[] = "%PDF-";
static const NSUInteger pdfHeaderLength = sizeof(pdfHeader) - 1;

static WKWebView *approvalBrowser(UIView *root) {
  if ([root isKindOfClass:WKWebView.class]) return (WKWebView *)root;
  for (UIView *child in root.subviews) {
    WKWebView *browser = approvalBrowser(child);
    if (browser) return browser;
  }
  return nil;
}

// The process owns one directory across bridges and scenes. Discard any files
// from an earlier launch that terminated before React could release a review.
static NSURL *reviewDirectory(void) {
  static NSURL *directory;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    NSURL *temporary = [NSURL fileURLWithPath:NSTemporaryDirectory() isDirectory:YES];
    directory = [temporary URLByAppendingPathComponent:@"ae.uaepass.reactnative.reviews"
                                           isDirectory:YES];
    [NSFileManager.defaultManager removeItemAtURL:directory error:nil];
  });
  return directory;
}

@interface UaePassDownload : NSObject <NSURLSessionDataDelegate>
@property (nonatomic, copy) RCTPromiseResolveBlock resolve;
@property (nonatomic, copy) RCTPromiseRejectBlock reject;
- (void)start:(NSURL *)url approval:(NSURL *)approval browser:(WKWebView *)browser;
- (void)releaseFile;
@end

@implementation UaePassDownload {
  dispatch_queue_t _worker;
  NSURLSession *_session;
  NSURL *_file;
  NSFileHandle *_output;
  NSUInteger _received;
}

- (instancetype)init {
  if ((self = [super init])) {
    _worker = dispatch_queue_create("ae.uaepass.reactnative.review", DISPATCH_QUEUE_SERIAL);
  }
  return self;
}

- (void)start:(NSURL *)url approval:(NSURL *)approval browser:(WKWebView *)browser {
  if (!browser || !url.host || ![url.scheme isEqual:approval.scheme] ||
      ![url.host isEqual:approval.host] || ![(url.port ?: @0) isEqual:(approval.port ?: @0)]) {
    [self releaseFile];
    return;
  }
  // WebKit runs on the main thread. The deadline includes both WebKit lookups.
  __weak UaePassDownload *weakSelf = self;
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 20 * NSEC_PER_SEC), _worker, ^{
    UaePassDownload *download = weakSelf;
    if (download.resolve) [download cancelAndRemove];
  });
  WKHTTPCookieStore *store = browser.configuration.websiteDataStore.httpCookieStore;
  [browser evaluateJavaScript:@"navigator.userAgent"
            completionHandler:^(id agent, NSError *error) {
              if (![agent isKindOfClass:NSString.class] || error) {
                [weakSelf releaseFile];
                return;
              }
              [store getAllCookies:^(NSArray<NSHTTPCookie *> *cookies) {
                [weakSelf startRequest:url approval:approval agent:agent cookies:cookies];
              }];
            }];
}

- (void)startRequest:(NSURL *)url approval:(NSURL *)approval agent:(NSString *)agent
             cookies:(NSArray<NSHTTPCookie *> *)cookies {
  dispatch_async(_worker, ^{
    if (!self.resolve) return;
    NSURLSessionConfiguration *config = NSURLSessionConfiguration.ephemeralSessionConfiguration;
    config.timeoutIntervalForResource = 20;
    config.URLCache = nil;
    // Foundation applies domain, path, Secure and expiry rules to the request.
    for (NSHTTPCookie *cookie in cookies) [config.HTTPCookieStorage setCookie:cookie];
    NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:url];
    [request setValue:@"application/pdf" forHTTPHeaderField:@"Accept"];
    [request setValue:approval.absoluteString forHTTPHeaderField:@"Referer"];
    [request setValue:agent forHTTPHeaderField:@"User-Agent"];
    NSOperationQueue *delegate = [NSOperationQueue new];
    delegate.maxConcurrentOperationCount = 1;
    delegate.underlyingQueue = self->_worker;
    self->_session = [NSURLSession sessionWithConfiguration:config delegate:self delegateQueue:delegate];
    [[self->_session dataTaskWithRequest:request] resume];
  });
}

- (void)URLSession:(NSURLSession *)session
                          task:(NSURLSessionTask *)task
    willPerformHTTPRedirection:(NSHTTPURLResponse *)response
                    newRequest:(NSURLRequest *)request
             completionHandler:(void (^)(NSURLRequest *))completion {
  completion(nil);
}

- (void)URLSession:(NSURLSession *)session
              dataTask:(NSURLSessionDataTask *)task
    didReceiveResponse:(NSURLResponse *)response
     completionHandler:(void (^)(NSURLSessionResponseDisposition))completion {
  if (self.resolve && [response isKindOfClass:NSHTTPURLResponse.class] &&
      ((NSHTTPURLResponse *)response).statusCode == 200 &&
      [response.MIMEType.lowercaseString isEqual:@"application/pdf"] &&
      response.expectedContentLength <= (int64_t)maximumPdfBytes) {
    NSURL *directory = reviewDirectory();
    NSFileManager *files = NSFileManager.defaultManager;
    if ([files createDirectoryAtURL:directory withIntermediateDirectories:YES attributes:nil error:nil]) {
      _file = [directory URLByAppendingPathComponent:[NSUUID.UUID.UUIDString stringByAppendingString:@".partial"]];
      if ([files createFileAtPath:_file.path contents:nil
                      attributes:@{NSFileProtectionKey : NSFileProtectionComplete, NSFilePosixPermissions : @0600}]) {
        _output = [NSFileHandle fileHandleForWritingToURL:_file error:nil];
      }
    }
  }
  completion(_output ? NSURLSessionResponseAllow : NSURLSessionResponseCancel);
}

- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task didReceiveData:(NSData *)data {
  if (!_output || data.length == 0) return;
  if (data.length > maximumPdfBytes - _received ||
      (_received < pdfHeaderLength && memcmp(data.bytes, pdfHeader + _received,
                                             MIN(data.length, pdfHeaderLength - _received)) != 0) ||
      ![_output writeData:data error:nil]) {
    [self cancelAndRemove];
    return;
  }
  _received += data.length;
}

- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didCompleteWithError:(NSError *)error {
  [session finishTasksAndInvalidate];
  _session = nil;
  if (!self.resolve) return;
  BOOL closed = [_output closeAndReturnError:nil];
  _output = nil;
  NSURL *pdf = [_file.URLByDeletingPathExtension URLByAppendingPathExtension:@"pdf"];
  if (error || !closed || _received < pdfHeaderLength ||
      ![NSFileManager.defaultManager moveItemAtURL:_file toURL:pdf error:nil]) {
    [self cancelAndRemove];
    return;
  }
  _file = pdf;
  RCTPromiseResolveBlock resolve = self.resolve;
  self.resolve = nil;
  self.reject = nil;
  resolve(pdf.absoluteString);
}

// URLSession callbacks, cancellation and release all use this transfer's serial queue.
- (void)cancelAndRemove {
  [_session invalidateAndCancel];
  _session = nil;
  [_output closeAndReturnError:nil];
  _output = nil;
  if (_file) {
    [NSFileManager.defaultManager removeItemAtURL:_file error:nil];
    _file = nil;
  }
  RCTPromiseRejectBlock reject = self.reject;
  self.reject = nil;
  self.resolve = nil;
  if (reject) reject(@"reviewFailed", @"The document could not be opened.", nil);
}

- (void)releaseFile {
  dispatch_async(_worker, ^{ [self cancelAndRemove]; });
}
@end

@implementation RNUaePassMobile {
  NSMutableDictionary<NSString *, UaePassDownload *> *_downloads;
}
// React Native 0.88 exposes Fabric tag lookup to native modules through this registry.
@synthesize viewRegistry_DEPRECATED = _viewRegistry_DEPRECATED;

+ (NSString *)moduleName {
  return @"UaePassMobile";
}

- (instancetype)init {
  if ((self = [super init])) {
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
      reviewDirectory();
    });
  }
  return self;
}

- (NSString *)randomState {
  uint8_t bytes[32];
  if (SecRandomCopyBytes(kSecRandomDefault, sizeof(bytes), bytes) != errSecSuccess) {
    @throw [NSException exceptionWithName:NSInternalInconsistencyException
                                   reason:@"Secure random generation failed"
                                 userInfo:nil];
  }
  static const char digits[] = "0123456789abcdef";
  char hex[sizeof(bytes) * 2];
  for (NSUInteger i = 0; i < sizeof(bytes); ++i) {
    hex[2 * i] = digits[bytes[i] >> 4];
    hex[2 * i + 1] = digits[bytes[i] & 15];
  }
  return [[NSString alloc] initWithBytes:hex length:sizeof(hex) encoding:NSASCIIStringEncoding];
}

- (void)downloadReview:(NSString *)identifier
              document:(NSString *)document
              approval:(NSString *)approval
          containerTag:(double)containerTag
               resolve:(RCTPromiseResolveBlock)resolve
                reject:(RCTPromiseRejectBlock)reject {
  dispatch_async(dispatch_get_main_queue(), ^{
    if (!self->_downloads) self->_downloads = [NSMutableDictionary dictionary];
    if (self->_downloads[identifier]) {
      reject(@"reviewFailed", @"The document could not be opened.", nil);
      return;
    }
    UaePassDownload *download = [UaePassDownload new];
    self->_downloads[identifier] = download;
    download.resolve = resolve;
    download.reject = reject;
    UIView *container = [self->_viewRegistry_DEPRECATED viewForReactTag:@(containerTag)];
    [download start:[NSURL URLWithString:document]
           approval:[NSURL URLWithString:approval]
            browser:approvalBrowser(container)];
  });
}

- (void)releaseReview:(NSString *)identifier {
  dispatch_async(dispatch_get_main_queue(), ^{
    [self->_downloads[identifier] releaseFile];
    [self->_downloads removeObjectForKey:identifier];
  });
}

- (void)invalidate {
  dispatch_async(dispatch_get_main_queue(), ^{
    for (UaePassDownload *download in self->_downloads.allValues) [download releaseFile];
    [self->_downloads removeAllObjects];
  });
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params {
  return std::make_shared<facebook::react::NativeUaePassMobileSpecJSI>(params);
}
@end
