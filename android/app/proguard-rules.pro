# Asset Track ProGuard / R8 Release Rules

# Preserve Capacitor WebView JS bridge & annotated plugin methods
-keep class com.getcapacitor.** { *; }
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
    @com.getcapacitor.PluginMethod <methods>;
}
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keep @com.getcapacitor.NativePlugin class * { *; }

# Keep app entry Activity and installed Capacitor plugin packages
-keep class com.fytrek.assettrack.** { *; }
-keep class com.capacitorjs.plugins.** { *; }
-keep class ee.forgr.** { *; }

# Google Play Billing & Store annotations
-keep class com.android.billingclient.** { *; }
-dontwarn com.android.billingclient.**
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod

# Keep compact stack trace lines while scrubbing original file names
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
