@file:JvmName("CoroutinesKt")

package com.lagradost.cloudstream3.utils

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

object Coroutines {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    fun main(work: suspend () -> Unit): Job = scope.launch {
        try {
            work()
        } catch (t: Throwable) {
            t.printStackTrace(System.err)
        }
    }

    fun <T> T.main(work: suspend CoroutineScope.(T) -> Unit): Job = scope.launch {
        try {
            work(this@main)
        } catch (t: Throwable) {
            t.printStackTrace(System.err)
        }
    }

    fun ioSafe(work: suspend () -> Unit): Job = scope.launch(Dispatchers.IO) {
        try {
            work()
        } catch (t: Throwable) {
            t.printStackTrace(System.err)
        }
    }

    fun <T> T.ioSafe(work: suspend CoroutineScope.(T) -> Unit): Job = scope.launch(Dispatchers.IO) {
        try {
            work(this@ioSafe)
        } catch (t: Throwable) {
            t.printStackTrace(System.err)
        }
    }

    fun <T> ioWorkSafe(work: suspend CoroutineScope.() -> T?): Job = scope.launch(Dispatchers.IO) {
        try {
            work()
        } catch (t: Throwable) {
            t.printStackTrace(System.err)
        }
    }

    fun <T> ioWork(work: suspend CoroutineScope.() -> T?): Job = scope.launch(Dispatchers.IO) {
        try {
            work()
        } catch (t: Throwable) {
            t.printStackTrace(System.err)
        }
    }

    fun runOnMainThread(work: () -> Unit) {
        try {
            work()
        } catch (t: Throwable) {
            t.printStackTrace(System.err)
        }
    }
}

suspend fun <A, B> Iterable<A>.apmap(f: suspend (A) -> B): List<B> = coroutineScope {
    map { async(Dispatchers.IO) { f(it) } }.awaitAll()
}

suspend fun <A, B> Iterable<A>.amap(f: suspend (A) -> B): List<B> = apmap(f)

suspend fun <A, B> Iterable<A>.apmapIndexed(f: suspend (Int, A) -> B): List<B> = coroutineScope {
    mapIndexed { idx, item -> async(Dispatchers.IO) { f(idx, item) } }.awaitAll()
}

suspend fun argamap(vararg transforms: suspend () -> Unit) = coroutineScope {
    transforms.map { fn ->
        async(Dispatchers.IO) {
            try {
                fn()
            } catch (t: Throwable) {
                t.printStackTrace(System.err)
            }
        }
    }.awaitAll()
}
