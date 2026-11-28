package cn.limpu.hita.data.source.web.eas

import android.annotation.SuppressLint
import androidx.lifecycle.LiveData
import androidx.lifecycle.MutableLiveData
import cn.limpu.hita.data.model.eas.*
import cn.limpu.hita.data.model.eas.CourseItem
import cn.limpu.hita.data.model.eas.EASToken
import cn.limpu.hita.data.model.eas.ShenzhenCourseCatalogItem
import cn.limpu.hita.data.model.eas.ShenzhenCourseCatalogSource
import cn.limpu.hita.data.model.eas.TermItem
import cn.limpu.hita.data.model.timetable.TermSubject
import cn.limpu.hita.data.model.timetable.TimeInDay
import cn.limpu.hita.data.model.timetable.TimePeriodInDay
import cn.limpu.hita.utils.CourseCodeUtils
import cn.limpu.hita.utils.JsonUtils
import cn.limpu.hita.utils.LogUtils
import com.limpu.component.data.DataState
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import org.json.JSONObject
import org.jsoup.Connection

/** 深圳课表查询与解析；通过注入函数使用宿主的 HTTP 请求和会话认证能力。 */
internal class ShenzhenTimetableWebSource(
    private val jwFormPost: (EASToken, String, Map<String, String>, String) -> Connection.Response,
    private val jsonPost: (EASToken, String, String, String) -> Connection.Response,
    private val isJwAuthenticationExpired: (Connection.Response) -> Boolean,
    private val debugWeek: Int,
    private val debugDow: Int,
) {
    /** Blocking sockets finish on IO; cancellation prevents every subsequent request and delivery. */
    private suspend fun checkedJsonPost(token: EASToken, path: String, body: String, role: String): Connection.Response {
        val context = currentCoroutineContext()
        context.ensureActive()
        return try { jsonPost(token, path, body, role) } finally { context.ensureActive() }
    }

    private suspend fun checkedJwFormPost(token: EASToken, path: String, form: Map<String, String>, referer: String): Connection.Response {
        val context = currentCoroutineContext()
        context.ensureActive()
        return try { jwFormPost(token, path, form, referer) } finally { context.ensureActive() }
    }

    private suspend fun checkedSelectedSubjects(token: EASToken, term: TermItem, studentType: String): Connection.Response =
        checkedJwFormPost(token, "/Xsxk/queryYxkc?sf_request_type=ajax", shenzhenSelectedSubjectsForm(token, term, studentType), "/Xsxk/query/1")

    @SuppressLint("SimpleDateFormat")
    fun getStartDate(token: EASToken, term: TermItem): LiveData<DataState<Calendar>> =
        legacyTimetableQuery { getStartDateOnce(token, term) }

    suspend fun getStartDateOnce(token: EASToken, term: TermItem): DataState<Calendar> {
        val selected = term.timetableQueryCopy()
        val useWeb = token.accessToken.isNullOrBlank() && token.hasShenzhenWebSession()
        return withContext(Dispatchers.IO) {
            currentCoroutineContext().ensureActive()
            requestStartDate(token, selected, useWeb)
        }
    }

    private suspend fun requestStartDate(token: EASToken, term: TermItem, useWeb: Boolean): DataState<Calendar> {
        if (useWeb) return requestCoursePlanningStartDate(token, term)
        try {
            val calendar = Calendar.getInstance()
            calendar.firstDayOfWeek = Calendar.MONDAY
            // 用第1周课表矩阵接口获取第1天日期
            val weekBody = """{"xn":"${term.yearCode}","xq":"${term.termCode}","zc":"1","type":"json"}"""
            val weekResp = checkedJsonPost(token, "/app/Kbcx/query", weekBody, "06")
            val weekJo = JsonUtils.getJsonObject(weekResp.body())
            val contentArr = weekJo?.optJSONArray("content")
            val df = SimpleDateFormat("yyyy-MM-dd")
            if (contentArr != null) {
                for (i in 0 until contentArr.length()) {
                    val obj = contentArr.optJSONObject(i) ?: continue
                    val rqList = obj.optJSONArray("rqList") ?: continue
                    val firstDay = rqList.optJSONObject(0) ?: continue
                    val rq = firstDay.optString("RQ")
                    if (rq.isNotEmpty()) {
                        val parsed = df.parse(rq)
                        if (parsed != null) calendar.timeInMillis = parsed.time
                    }
                    break
                }
            }
            return DataState(calendar)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (e: Exception) {
            currentCoroutineContext().ensureActive()
            LogUtils.e("getStartDate: failed, error=${e.message}", e)
            return DataState(DataState.STATE.FETCH_FAILED, e.message)
        }
    }

    fun getShenzhenCoursePlanningStartDate(token: EASToken, term: TermItem): LiveData<DataState<Calendar>> =
        legacyTimetableQuery { getShenzhenCoursePlanningStartDateOnce(token, term) }

    suspend fun getShenzhenCoursePlanningStartDateOnce(token: EASToken, term: TermItem): DataState<Calendar> {
        val selected = term.timetableQueryCopy()
        val hasWebSession = token.hasShenzhenWebSession()
        return withContext(Dispatchers.IO) {
            currentCoroutineContext().ensureActive()
            if (hasWebSession) requestCoursePlanningStartDate(token, selected)
            else DataState(DataState.STATE.NOT_LOGGED_IN, "请先连接深圳 Web 教务")
        }
    }

    private suspend fun requestCoursePlanningStartDate(token: EASToken, term: TermItem): DataState<Calendar> {
        try {
            val response = checkedJwFormPost(token, "/component/queryRlZcSj", mapOf("xn" to term.yearCode, "xq" to term.termCode, "djz" to "1"), "/Xsxk/query/1")
            if (isJwAuthenticationExpired(response)) {
                return DataState(DataState.STATE.NOT_LOGGED_IN, "深圳 Web 会话已失效")
            }
            val date = ShenzhenWebAcademicParser.parseStartDate(response.body())
            if (response.statusCode() != 200 || date == null) {
                return DataState(DataState.STATE.FETCH_FAILED, "未获取到第一教学周日期")
            }
            val calendar = Calendar.getInstance().apply {
                clear()
                firstDayOfWeek = Calendar.MONDAY
                set(date.year, date.monthValue - 1, date.dayOfMonth)
            }
            return DataState(calendar, DataState.STATE.SUCCESS)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            currentCoroutineContext().ensureActive()
            return DataState(DataState.STATE.FETCH_FAILED, error.message)
        }
    }

    fun getShenzhenCoursePlanningScheduleStructure(token: EASToken, term: TermItem): LiveData<DataState<MutableList<TimePeriodInDay>>> =
        legacyTimetableQuery { getShenzhenCoursePlanningScheduleStructureOnce(token, term) }

    suspend fun getShenzhenCoursePlanningScheduleStructureOnce(token: EASToken, term: TermItem): DataState<MutableList<TimePeriodInDay>> {
        val selected = term.timetableQueryCopy()
        val hasWebSession = token.hasShenzhenWebSession()
        val studentType = token.getStudentType()
        return withContext(Dispatchers.IO) {
            currentCoroutineContext().ensureActive()
            if (hasWebSession) requestCoursePlanningSchedule(token, selected, studentType)
            else DataState(DataState.STATE.NOT_LOGGED_IN, "请先连接深圳 Web 教务")
        }
    }

    private suspend fun requestCoursePlanningSchedule(token: EASToken, term: TermItem, studentType: String): DataState<MutableList<TimePeriodInDay>> {
        try {
            val selectionResponse = checkedSelectedSubjects(token, term, studentType)
            if (isJwAuthenticationExpired(selectionResponse)) {
                return DataState(DataState.STATE.NOT_LOGGED_IN, "深圳 Web 会话已失效")
            }
            val selectionSchedule = selectionResponse
                .takeIf { it.statusCode() == 200 }
                ?.let { ShenzhenWebAcademicParser.parseScheduleStructure(it.body()) }
            if (!selectionSchedule.isNullOrEmpty()) {
                return DataState(selectionSchedule, DataState.STATE.SUCCESS)
            }

            val response = checkedJwFormPost(token, "/component/queryKbjg", mapOf(
                    "xn" to term.yearCode,
                    "xq" to term.termCode,
                    "pylx" to studentType
                ), "/Xsxk/query/1")
            if (isJwAuthenticationExpired(response)) {
                return DataState(DataState.STATE.NOT_LOGGED_IN, "深圳 Web 会话已失效")
            }
            val schedule = ShenzhenWebAcademicParser.parseScheduleStructure(response.body())
            if (response.statusCode() != 200 || schedule.isNullOrEmpty()) {
                return DataState(DataState.STATE.FETCH_FAILED, "节次结构解析失败")
            } else {
                return DataState(schedule, DataState.STATE.SUCCESS)
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            currentCoroutineContext().ensureActive()
            return DataState(DataState.STATE.FETCH_FAILED, error.message)
        }
    }

    // ================================================================ 已选课程
    fun getSubjectsOfTerm(token: EASToken, term: TermItem): LiveData<DataState<MutableList<TermSubject>>> =
        legacyTimetableQuery { getSubjectsOfTermOnce(token, term) }

    suspend fun getSubjectsOfTermOnce(token: EASToken, term: TermItem): DataState<MutableList<TermSubject>> {
        val selected = term.timetableQueryCopy()
        val useWeb = ShenzhenCoreDataSourcePolicy.shouldUseWebFallback(token)
        val studentType = token.getStudentType()
        return withContext(Dispatchers.IO) {
            currentCoroutineContext().ensureActive()
            if (useWeb) requestWebSubjects(token, selected, studentType)
            else requestSubjects(token, selected, studentType)
        }
    }

    private suspend fun requestSubjects(token: EASToken, term: TermItem, studentType: String): DataState<MutableList<TermSubject>> {
        val result: MutableList<TermSubject> = ArrayList()
        try {
            val pylxRaw = studentType
            val pylxPad = pylxRaw.padStart(2, '0')
            val pylxCandidates = linkedSetOf(pylxRaw, pylxPad)
            val roleCandidates = listOf("01", "06")
            val xnxqCandidates = linkedSetOf(
                term.getCode(),
                "${term.yearCode}-${term.termCode}",
                term.yearCode + term.termCode.padStart(2, '0'),
                "${term.yearCode}-${term.termCode.padStart(2, '0')}"
            )
            val xkfsCandidates = listOf("yixuan", "")
            var yxkc: org.json.JSONArray? = null
            for (roleHeader in roleCandidates) {
                for (pylx in pylxCandidates) {
                    for (xnxq in xnxqCandidates) {
                        for (xkfs in xkfsCandidates) {
                            val body =
                                """{"RoleCode":"$roleHeader","p_pylx":"$pylx","p_xn":"${term.yearCode}","p_xq":"${term.termCode}","p_xnxq":"$xnxq","p_gjz":"","p_kc_gjz":"","p_xkfsdm":"$xkfs"}"""
                            val resp = checkedJsonPost(token, "/app/Xsxk/queryYxkc?_lang=zh_CN", body, roleHeader)
                            val jo = JsonUtils.getJsonObject(resp.body())
                            val list = extractYxkcList(jo)
                            if (list != null && list.length() > 0) {
                                yxkc = list
                                break
                            }
                        }
                        if (yxkc != null) break
                    }
                    if (yxkc != null) break
                }
                if (yxkc != null) break
            }
            yxkc?.let {
                for (i in 0 until it.length()) {
                    val subject = it.optJSONObject(i) ?: continue
                    val s = TermSubject()
                    val rawCode = subject.optString("kcdm")
                    s.code = CourseCodeUtils.normalize(rawCode) ?: rawCode
                    s.name = subject.optString("kcmc", "")
                    s.school = subject.optString("kkyxmc")
                    s.teacher = extractSelectedTeacher(subject)
                    s.credit = subject.optString("xf").toFloatOrNull() ?: 0f
                    s.key = subject.optString("id")
                    s.field = optStringFirst(subject, listOf("kclbmc", "KCLBMC"))
                    s.selectCategory = optStringFirst(
                        subject,
                        listOf("rwlxmc", "RWLXMC", "xkfsmc", "XKFSMC", "xklbmc", "XKLBMC")
                    )
                    s.nature = optStringFirst(subject, listOf("kcxzmc", "KCXZMC"))
                    when (subject.optString("kcxzmc")) {
                        "必修" -> s.type = TermSubject.TYPE.COM_A
                        "限选" -> s.type = TermSubject.TYPE.OPT_A
                        "任选" -> s.type = TermSubject.TYPE.OPT_B
                    }
                    val rwlxmc = subject.optString("rwlxmc", "")
                    if (rwlxmc.contains("MOOC", ignoreCase = true))
                        s.type = TermSubject.TYPE.MOOC
                    result.add(s)
                }
            }
            return DataState(result)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (e: Exception) {
            currentCoroutineContext().ensureActive()
            LogUtils.e("getSubjectsOfTerm: failed, error=${e.message}", e)
            return DataState(DataState.STATE.FETCH_FAILED, e.message)
        }
    }

    private suspend fun requestWebSubjects(token: EASToken, term: TermItem, studentType: String): DataState<MutableList<TermSubject>> {
        try {
            val response = checkedSelectedSubjects(token, term, studentType)
            if (isJwAuthenticationExpired(response)) {
                return DataState(DataState.STATE.NOT_LOGGED_IN, "深圳 Web 会话已失效")
            }
            val subjects = ShenzhenWebAcademicParser.parseSelectedSubjects(response.body())
            if (response.statusCode() != 200 || subjects == null) {
                return DataState(DataState.STATE.FETCH_FAILED, "已选课程解析失败")
            } else {
                return DataState(subjects, DataState.STATE.SUCCESS)
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            currentCoroutineContext().ensureActive()
            return DataState(DataState.STATE.FETCH_FAILED, error.message)
        }
    }

    internal fun requestShenzhenWebSelectedSubjects(
        token: EASToken,
        term: TermItem
    ): Connection.Response = jwFormPost(token, "/Xsxk/queryYxkc?sf_request_type=ajax", shenzhenSelectedSubjectsForm(token, term), "/Xsxk/query/1")

    internal fun shenzhenSelectedSubjectsForm(
        token: EASToken,
        term: TermItem,
        studentType: String = token.getStudentType(),
    ): Map<String, String> = mapOf(
            "cxsfmt" to "0",
            "p_pylx" to studentType,
            "mxpylx" to studentType,
            "p_sfgldjr" to "0",
            "p_sfredis" to "0",
            "p_sfsyxkgwc" to "0",
            "p_xktjz" to "",
            "p_chaxunxh" to "",
            "p_gjz" to "",
            "p_skjs" to "",
            "p_xn" to term.yearCode,
            "p_xq" to term.termCode,
            "p_xnxq" to term.getCode(),
            "p_xkfsdm" to "yixuan",
            "p_xiaoqu" to "",
            "p_kkyx" to "",
            "p_kclb" to "",
            "p_xkxs" to "",
            "p_dyc" to "",
            "p_kkxnxq" to "",
            "p_id" to "",
            "p_sfhlctkc" to "0",
            "p_sfhllrlkc" to "0",
            "p_kxsj_xqj" to "",
            "p_kxsj_ksjc" to "",
            "p_kxsj_jsjc" to "",
            "p_kcdm_js" to "",
            "p_kcdm_cxrw" to "",
            "p_kcdm_cxrw_zckc" to "",
            "p_kc_gjz" to "",
            "p_xzcxtjz_nj" to "",
            "p_xzcxtjz_yx" to "",
            "p_xzcxtjz_zy" to "",
            "p_xzcxtjz_zyfx" to "",
            "p_xzcxtjz_bj" to "",
            "p_sfxsgwckb" to "1",
            "p_skyy" to "",
            "p_sfmxzj" to "",
            "p_chaxunxkfsdm" to "",
            "pageNum" to "1",
            "pageSize" to "200"
        )

    fun getShenzhenSelectedCourses(
        token: EASToken,
        term: TermItem
    ): LiveData<DataState<List<ShenzhenCourseCatalogItem>>> {
        val result = MutableLiveData<DataState<List<ShenzhenCourseCatalogItem>>>(
            DataState(DataState.STATE.NOTHING)
        )
        Thread {
            if (!token.hasShenzhenWebSession()) {
                result.postValue(DataState(DataState.STATE.NOT_LOGGED_IN, "请先连接深圳 Web 教务"))
                return@Thread
            }
            runCatching {
                val response = requestShenzhenWebSelectedSubjects(token, term)
                if (isJwAuthenticationExpired(response)) {
                    error("深圳 Web 会话已失效")
                }
                check(response.statusCode() == 200) { "已选课程读取失败" }
                ShenzhenCourseCatalogParser.parsePage(
                    response.body(),
                    ShenzhenCourseCatalogSource.AVAILABLE,
                    token.getStudentType()
                )?.items ?: error("已选课程解析失败")
            }.onSuccess {
                result.postValue(DataState(it, DataState.STATE.SUCCESS))
            }.onFailure { error ->
                val state = if (error.message?.contains("会话已失效") == true) {
                    DataState.STATE.NOT_LOGGED_IN
                } else {
                    DataState.STATE.FETCH_FAILED
                }
                result.postValue(DataState(state, error.message))
            }
        }.start()
        return result
    }

    // ================================================================ 周课表（按周矩阵：/app/Kbcx/query）
    fun getTimetableOfTerm(term: TermItem, token: EASToken): LiveData<DataState<List<CourseItem>>> =
        legacyTimetableQuery { getTimetableOfTermOnce(term, token) }

    suspend fun getTimetableOfTermOnce(term: TermItem, token: EASToken): DataState<List<CourseItem>> {
        val selected = term.timetableQueryCopy()
        val useWeb = token.accessToken.isNullOrBlank() && token.hasShenzhenWebSession()
        val studentType = token.getStudentType()
        return withContext(Dispatchers.IO) {
            currentCoroutineContext().ensureActive()
            if (useWeb) requestWebTimetable(token, selected, studentType)
            else requestTimetable(token, selected, studentType)
        }
    }

    private suspend fun requestTimetable(token: EASToken, term: TermItem, studentType: String): DataState<List<CourseItem>> {
        try {
            // 策略1：先尝试 querykbrczong 总览接口
            val zongResult = fetchTimetableFromOverview(token, term)
            if (!zongResult.isNullOrEmpty()) {
                LogUtils.d("getTimetableOfTerm: using overview result, count=${zongResult.size}")
                return DataState(zongResult, DataState.STATE.SUCCESS)
            }

            // 策略2：总览没结果，走 Kbcx/query + querykbrcbyday 周表路径
            LogUtils.d("getTimetableOfTerm: overview empty, falling back to week schedule")
            val merged = linkedMapOf<String, CourseItem>()
            fetchSelectedCourseNameByCode(token, term, studentType)
            val dayScheduleCache = java.util.concurrent.ConcurrentHashMap<String, List<DayScheduleItem>>()
            val requests = Semaphore(4)

            // 收集所有需要富化的日期，然后并行请求
            val enrichmentNeeded = java.util.concurrent.ConcurrentLinkedQueue<String>()
            data class WeekData(val week: Int, val kcxxList: org.json.JSONArray, val weekDates: List<String>)
            val allWeekData = mutableListOf<WeekData>()

            // 并行获取所有周数据
            val fetchedWeekData = coroutineScope {
                (1..25).map { week ->
                    async {
                        requests.withPermit {
                            val kbBody = """{"xn":"${term.yearCode}","xq":"${term.termCode}","zc":"$week","type":"json"}"""
                            val kbResp = checkedJsonPost(token, "/app/Kbcx/query", kbBody, "06")
                            val kbJo = JsonUtils.getJsonObject(kbResp.body()) ?: return@withPermit null
                            if (kbJo.optInt("code", -1) != 200) return@withPermit null

                            val contentArr = kbJo.optJSONArray("content") ?: return@withPermit null
                            val kcxxList = extractKcxxListFromKbcxContent(contentArr)
                            val weekDates = extractWeekDatesFromKbcx(contentArr)
                            if (kcxxList.length() == 0) {
                                return@withPermit null
                            }
                            WeekData(week, kcxxList, weekDates)
                        }
                    }
                }.awaitAll().filterNotNull().sortedBy { it.week }
            }

            // 第一遍：收集需要富化的日期
            for (wd in fetchedWeekData) {
                val weekDates = wd.weekDates
                for (i in 0 until wd.kcxxList.length()) {
                    val kc = wd.kcxxList.optJSONObject(i) ?: continue
                    val kbxx = kc.optString("KBXX", "")
                    if (kbxx.contains("...") || kbxx.contains("[") || kbxx.contains("【实验】")) {
                        val dow = kc.optInt("XQJ", -1)
                        val dateForDow = weekDates.getOrNull(dow - 1)
                        if (!dateForDow.isNullOrBlank() && !dayScheduleCache.containsKey(dateForDow)) {
                            enrichmentNeeded.add(dateForDow)
                        }
                    }
                }
                allWeekData.add(wd)
            }

            // 并行请求所有需要富化的日期
            if (enrichmentNeeded.isNotEmpty()) {
                LogUtils.d("getTimetableOfTerm: fetching ${enrichmentNeeded.size} day schedules in parallel")
                coroutineScope {
                    enrichmentNeeded.distinct().map { date ->
                        async {
                            requests.withPermit {
                                dayScheduleCache[date] = fetchDaySchedule(token, date)
                            }
                        }
                    }.awaitAll()
                }
            }

            // 第二遍：解析课程数据（日课表已在缓存中）
            for (wd in allWeekData) {
                val week = wd.week
                val kcxxList = wd.kcxxList
                val weekDates = wd.weekDates
                val debugWeekRows = mutableListOf<CourseItem>()
                for (i in 0 until kcxxList.length()) {
                    val kc = kcxxList.optJSONObject(i) ?: continue
                    val dow = kc.optInt("XQJ", -1)
                    val ksjc = kc.optInt("KSJC", -1)
                    val jsjc = kc.optInt("JSJC", -1)
                    if (dow !in 1..7 || ksjc <= 0) continue

                    val kbxx = kc.optString("KBXX", "")
                    val rawCode = kc.optString("KCDM", "")
                    val code = CourseCodeUtils.normalize(rawCode) ?: rawCode
                    val fallbackName = normalizedCourseName(kbxx)
                    if (fallbackName.isBlank()) continue

                    val classroom = extractClassroomFromKbxx(kbxx) ?: ""
                    val sessionHint = extractSessionHint(kbxx)

                    // 只在 KBXX 包含 ... 或 [] 时才查日课表
                    val needsEnrichment = kbxx.contains("...") || kbxx.contains("[")
                    val dateForDow = weekDates.getOrNull(dow - 1)
                    val canonicalName = if (needsEnrichment && !dateForDow.isNullOrBlank()) {
                        val daySchedules = dayScheduleCache[dateForDow]
                        if (daySchedules != null) bestDayScheduleRawName(daySchedules, dow, ksjc, jsjc, classroom) else null
                    } else null

                    val displayName = composeCourseDisplayName(canonicalName, fallbackName, sessionHint)

                    val teacher = extractTeacher(kc, displayName, kbxx)
                    val last = if (jsjc >= ksjc) jsjc - ksjc + 1 else 1

                    val course = CourseItem().apply {
                        this.code = code
                        this.name = displayName
                        this.rawName = displayName
                        this.teacher = teacher
                        this.classroom = classroom
                        this.dow = dow
                        this.begin = ksjc
                        this.last = last
                        this.weeks = mutableListOf(week)
                    }
                    if (week == debugWeek && dow == debugDow) {
                        debugWeekRows.add(copyCourse(course))
                    }
                    upsertCourse(merged, course)
                }
                if (week == debugWeek) {
                    val summary = debugWeekRows
                        .sortedWith(compareBy<CourseItem> { it.dow }.thenBy { it.begin })
                        .joinToString(" || ") { debugCourseIdentity(it) }
                    LogUtils.d("[DBG] raw week=$week dow=$debugDow rows=${debugWeekRows.size} term=${term.getCode()} -> $summary")
                }
            }

            val result = merged.values.toMutableList()
            result.forEach { it.weeks = it.weeks.distinct().sorted().toMutableList() }
            result.sortWith(compareBy<CourseItem> { it.dow }.thenBy { it.begin }.thenBy { it.name })
            val debugBeforeMerge = result
                .filter { it.dow == debugDow && it.weeks.contains(debugWeek) }
                .sortedWith(compareBy<CourseItem> { it.begin }.thenBy { it.name })
            LogUtils.d(
                "[DBG] dedup week=$debugWeek dow=$debugDow count=${debugBeforeMerge.size} term=${term.getCode()} -> " +
                    debugBeforeMerge.joinToString(" || ") { debugCourseIdentity(it) }
            )
            val mergedAdjacent = mergeAdjacentCourses(result)
            val debugAfterMerge = mergedAdjacent
                .filter { it.dow == debugDow && it.weeks.contains(debugWeek) }
                .sortedWith(compareBy<CourseItem> { it.begin }.thenBy { it.name })
            LogUtils.d(
                "[DBG] merged week=$debugWeek dow=$debugDow count=${debugAfterMerge.size} term=${term.getCode()} -> " +
                    debugAfterMerge.joinToString(" || ") { debugCourseIdentity(it) }
            )

            if (mergedAdjacent.isEmpty()) {
                return DataState(DataState.STATE.FETCH_FAILED, "未获取到课表数据")
            } else {
                return DataState(mergedAdjacent, DataState.STATE.SUCCESS)
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (e: Exception) {
            currentCoroutineContext().ensureActive()
            LogUtils.e("getTimetableOfTerm: failed, error=${e.message}", e)
            return DataState(DataState.STATE.FETCH_FAILED, e.message)
        }
    }

    private suspend fun requestWebTimetable(token: EASToken, term: TermItem, studentType: String): DataState<List<CourseItem>> {
        try {
            val timetableResponse = checkedJwFormPost(token, "/xszykb/queryxszykbzong", mapOf("xn" to term.yearCode, "xq" to term.termCode), "/xszykb/queryxszykb")
            if (isJwAuthenticationExpired(timetableResponse)) {
                return DataState(DataState.STATE.NOT_LOGGED_IN, "深圳 Web 会话已失效")
            }
            val subjectResponse = checkedSelectedSubjects(token, term, studentType)
            val subjects = if (isJwAuthenticationExpired(subjectResponse)) {
                emptyList()
            } else {
                ShenzhenWebAcademicParser.parseSelectedSubjects(subjectResponse.body()).orEmpty()
            }
            val courses = ShenzhenWebAcademicParser.parseTimetable(timetableResponse.body(), subjects)
            if (timetableResponse.statusCode() != 200 || courses == null) {
                return DataState(DataState.STATE.FETCH_FAILED, "个人课表解析失败")
            } else {
                return DataState(courses, DataState.STATE.SUCCESS)
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            currentCoroutineContext().ensureActive()
            return DataState(DataState.STATE.FETCH_FAILED, error.message)
        }
    }

    private fun extractKcxxListFromKbcxContent(contentArr: org.json.JSONArray): org.json.JSONArray {
        for (i in 0 until contentArr.length()) {
            val obj = contentArr.optJSONObject(i) ?: continue
            val arr = obj.optJSONArray("kcxxList") ?: continue
            return arr
        }
        return org.json.JSONArray()
    }

    private fun extractWeekDatesFromKbcx(contentArr: org.json.JSONArray): List<String> {
        val dates = mutableListOf<String>()
        for (i in 0 until contentArr.length()) {
            val obj = contentArr.optJSONObject(i) ?: continue
            val rqList = obj.optJSONArray("rqList") ?: continue
            for (j in 0 until rqList.length()) {
                val rq = rqList.optJSONObject(j)?.optString("RQ")?.trim().orEmpty()
                if (rq.isNotBlank()) dates.add(rq)
            }
        }
        return dates
    }

    private suspend fun fetchSelectedCourseNameByCode(
        token: EASToken,
        term: TermItem,
        studentType: String,
    ): Map<String, String> {
        return runCatching {
            val mapping = linkedMapOf<String, String>()
            val pylxRaw = studentType
            val pylxPad = pylxRaw.padStart(2, '0')
            val pylxCandidates = linkedSetOf(pylxRaw, pylxPad)
            val roleCandidates = listOf("01", "06")
            val xnxqCandidates = linkedSetOf(
                term.getCode(),
                "${term.yearCode}-${term.termCode}",
                term.yearCode + term.termCode.padStart(2, '0'),
                "${term.yearCode}-${term.termCode.padStart(2, '0')}"
            )
            val xkfsCandidates = listOf("yixuan", "")

            var yxkc: org.json.JSONArray? = null
            for (roleHeader in roleCandidates) {
                for (pylx in pylxCandidates) {
                    for (xnxq in xnxqCandidates) {
                        for (xkfs in xkfsCandidates) {
                            val body =
                                """{"RoleCode":"$roleHeader","p_pylx":"$pylx","p_xn":"${term.yearCode}","p_xq":"${term.termCode}","p_xnxq":"$xnxq","p_gjz":"","p_kc_gjz":"","p_xkfsdm":"$xkfs"}"""
                            val resp = checkedJsonPost(token, "/app/Xsxk/queryYxkc?_lang=zh_CN", body, roleHeader)
                            val jo = JsonUtils.getJsonObject(resp.body())
                            val list = extractYxkcList(jo)
                            if (list != null && list.length() > 0) {
                                yxkc = list
                                break
                            }
                        }
                        if (yxkc != null) break
                    }
                    if (yxkc != null) break
                }
                if (yxkc != null) break
            }

            yxkc?.let { list ->
                for (i in 0 until list.length()) {
                    val subject = list.optJSONObject(i) ?: continue
                    val rawCode = subject.optString("kcdm").trim()
                    val normalizedCode = CourseCodeUtils.normalize(rawCode)
                    val name = subject.optSt