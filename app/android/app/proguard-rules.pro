# Release shrinking (R8) keeps only what it can see being used. These are loaded by reflection.

# WorkManager's Room database (step sampling every 15 minutes) and its workers.
-keep class * extends androidx.room.RoomDatabase { <init>(); }
-keep class androidx.work.impl.** { *; }
-keep class * extends androidx.work.ListenableWorker { <init>(android.content.Context, androidx.work.WorkerParameters); }

# Our native bits: step sampler, bubble service, method channel.
-keep class ng.com.ichaka.companion.** { *; }

# Scheduled notifications store their details with Gson.
-keep class com.dexterous.** { *; }
-keepattributes Signature
-keep class com.google.gson.reflect.TypeToken { *; }
-keep class * extends com.google.gson.reflect.TypeToken
