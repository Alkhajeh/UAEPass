#import <Foundation/Foundation.h>

// React Native generates the TurboModule protocol as Objective-C++. Keep the
// public module header importable by Swift and Objective-C host projects.
#ifdef __cplusplus
#import <UaePassMobileSpec/UaePassMobileSpec.h>
@interface RNUaePassMobile : NSObject <NativeUaePassMobileSpec>
@end
#else
@class RNUaePassMobile;
#endif
